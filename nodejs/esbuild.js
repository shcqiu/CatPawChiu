import * as esbuild from 'esbuild';
import fs from 'fs';
import { createHash } from 'crypto';
import {getWebsiteBundle, getDanmuBundle} from "./esbuild-website.js";
import JavaScriptObfuscator from 'javascript-obfuscator';

const isDev = process.env.NODE_ENV === 'development'

let result = await esbuild.build({
    entryPoints: ['src/index.js'],
    outfile: 'dist/index.js',
    bundle: true,
    minify: true,
    write: true,
    metafile: true,
    format: 'cjs',
    platform: 'node',
    target: 'node18',
    // sizeopt-alias: dedupe ajv 8.20.0 x3 -> 1, semver 7.8.6 x2 -> 1
    alias: {
        ajv: './node_modules/@fastify/ajv-compiler/node_modules/ajv',
        semver: './node_modules/fastify/node_modules/semver',
    },
    sourcemap: isDev ? 'inline' : false,
    plugins: isDev ? [addWebsite(), genMd5()] : [obfuscator(), addWebsite(), genMd5()],
    define: {
        // 生成的配置库文件名：${DB_NAME}.db.json。默认 陌上尘，可用环境变量 DB 覆盖
        DB_NAME: JSON.stringify(process.env.DB || '陌上尘'),
    },
});

fs.writeFileSync('meta.server.json', JSON.stringify(result.metafile))

function addWebsite() {
    return {
        name: 'add-website',
        setup(build) {
            build.onEnd(async (_) => {
                const filePath = 'dist/index.js';
                const serverContent = fs.readFileSync(filePath, 'utf8');
                const websiteContent = await getWebsiteBundle();
                const danmuContent = await getDanmuBundle();

                fs.writeFileSync(filePath, websiteContent + danmuContent + serverContent);
            });
        },
    };
}

function genMd5() {
    return {
        name: 'gen-output-file-md5',
        setup(build) {
            build.onEnd(async (_) => {
                const md5 = createHash('md5').update(fs.readFileSync('dist/index.js')).digest('hex');
                fs.writeFileSync('dist/index.js.md5', md5);
            });
        },
    };
}

function obfuscator() {
    return {
        name: 'obfuscator',
        setup(build) {
            build.onLoad({ filter: /\.js$/ }, async (args) => {
                const contents = fs.readFileSync(args.path, 'utf8');
                if (contents.startsWith('//jiami-mark')) {
                    const obfuscationResult = JavaScriptObfuscator.obfuscate(contents,
                      {
                          compact: false,
                          controlFlowFlattening: true,
                          controlFlowFlatteningThreshold: 1,
                          numbersToExpressions: true,
                          simplify: true,
                          stringArrayShuffle: true,
                          splitStrings: true,
                          stringArrayThreshold: 1
                      }
                    );
                    return {
                        contents: obfuscationResult.getObfuscatedCode(),
                        loader: 'js'
                    };
                }
                return {
                    contents,
                    loader: 'js'
                };
            });
        }
    }
};