module.exports = {
  root: true,
  env: {node: true, browser: true, es2022: true},
  parserOptions: {
    ecmaVersion: 2022,
    sourceType: 'module',
    ecmaFeatures: {jsx: true},
  },
  ignorePatterns: [
    'dist/',
    'node_modules/',
    '_backup/',
    'extracted-douer/',
    'src/extracted-douer/**',
    // 第三方打包产物 / 兼容层：内部用了 eval 或引用未安装的 eslint 插件规则，不纳入本项目规则
    'src/danmu-service/esm-shim.cjs',
    'src/spider/video/doubi.js',
    'src/spider/video/juzhi.js',
    'meta.*.json',
  ],
  // 老项目里大量全局变量由宿主注入（catServerFactory、globalThis.Pans 等），
  // 先只开三条真正能抓到问题的规则，避免一上来就是几千条 no-undef 噪音。
  rules: {
    'no-eval': 'error',
    'no-empty': ['warn', {allowEmptyCatch: true}],
    'no-unused-vars': ['warn', {args: 'none', varsIgnorePattern: '^_', caughtErrors: 'none'}],
  },
};
