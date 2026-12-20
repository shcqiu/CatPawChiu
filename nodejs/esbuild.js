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
    plugins: isDev ? [finalizeBundle()] : [obfuscator(), finalizeBundle()],
    define: {
        // 生成的配置库文件名：${DB_NAME}.db.json。默认 陌上尘，可用环境变量 DB 覆盖
        DB_NAME: JSON.stringify(process.env.DB || '陌上尘'),
    },
});

fs.writeFileSync('meta.server.json', JSON.stringify(result.metafile))

/**
 * 收尾一步完成：先拼接前端/弹幕 bundle，再基于最终文件算 md5。
 * 原来拆成两个 onEnd 插件，md5 是否正确依赖插件注册顺序，这里合并后不再有这个隐患。
 */
function finalizeBundle() {
    return {
        name: 'finalize-bundle',
        setup(build) {
            build.onEnd(async (_) => {
                const filePath = 'dist/index.js';
                const serverContent = fs.readFileSync(filePath, 'utf8');
                const websiteContent = await getWebsiteBundle();
                const danmuContent = await getDanmuBundle();
                fs.writeFileSync(filePath, websiteContent + danmuContent + serverContent);
                const md5 = createHash('md5').update(fs.readFileSync(filePath)).digest('hex');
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