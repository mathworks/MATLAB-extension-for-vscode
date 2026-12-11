'use strict';
const path = require('path');

const commonConfig = {
  target: 'web',
  mode: 'development',
  devtool: 'source-map',
  output: {
    devtoolModuleFilenameTemplate: info => path.relative(path.resolve(__dirname, 'out'), info.absoluteResourcePath).replace(/\\/g, '/'),
  },
  resolve: {
    extensions: ['.ts', '.js'],
  },
  module: {
    rules: [
      {
        test: /\.ts$/,
        use: 'ts-loader',
        exclude: /node_modules/,
      },
    ],
  },
};

module.exports = [
  {
    ...commonConfig,
    name: 'browser-extension',
    target: 'webworker',
    mode: 'production',
    entry: {
      'web/extension': './src/web/extension.ts',
      'test/web/index': './src/test/web/index.ts',
    },
    output: {
      ...commonConfig.output,
      filename: '[name].js',
      path: path.resolve(__dirname, 'out'),
      libraryTarget: 'commonjs2',
    },
    externals: {
      vscode: 'commonjs vscode',
    },
    module: {
      rules: [{
        test: /\.ts$/,
        loader: 'ts-loader',
        options: { configFile: 'tsconfig.web.json' },
        exclude: /node_modules/,
      }],
    },
  },
  {
    ...commonConfig,
    entry: './src/workspacebrowser/webview-main.ts',
    output: {
      ...commonConfig.output,
      filename: 'bundle.js',
      path: path.resolve(__dirname, 'out'),
    },
  },
  {
    ...commonConfig,
    entry: './src/variableviewer/webview-main.ts',
    output: {
      ...commonConfig.output,
      filename: 'vv-bundle.js',
      path: path.resolve(__dirname, 'out'),
    },
  },
  {
    ...commonConfig,
    // 'development' mode defaults to an eval-based devtool, which a webview can only
    // run under a CSP allowing 'unsafe-eval'. A plain source map keeps the preview's
    // strict script-src workable and its stack traces readable.
    devtool: 'source-map',
    entry: './src/livescriptpreview/webview-main.ts',
    output: {
      ...commonConfig.output,
      filename: 'livescriptpreview-bundle.js',
      path: path.resolve(__dirname, 'out'),
    },
  },
];
