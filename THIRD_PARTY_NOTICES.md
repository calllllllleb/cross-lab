# 第三方组件

- RubiksSolverDemo，作者 or18，[固定提交 34de517ede9605246e488dc6e21d2df229718500](https://github.com/or18/RubiksSolverDemo/tree/34de517ede9605246e488dc6e21d2df229718500/dist/src/crossSolver)，GPL-3.0。原样使用的 `solver.js`、`solver.wasm`、`worker-persistent.js` 位于 `public/solver`；对应 C++ 源码、Emscripten 构建脚本和原始许可证位于 `vendor/rubiks-solver-demo`。原脚本使用 emsdk、Emscripten SIMD128、Asyncify、Embind 和 MODULARIZE。应用自己的槽位映射根据该版本输出校对，未修改上游。
- gan-web-bluetooth 3.0.2，Andy Fedotov，MIT；安装包包含版权及许可。项目通过 `patches/gan-web-bluetooth@3.0.2.patch` 为 GATT 服务发现中途断线增加一次重连。gan-cube-sample，Andy Fedotov，MIT；姿态变换参考 [固定提交 4bf0e31062be9a2952fe5d70abfb4d9a9eb3841f](https://github.com/afedotov/gan-cube-sample/blob/4bf0e31062be9a2952fe5d70abfb4d9a9eb3841f/src/index.ts)，其许可证见 `vendor/gan-cube-sample-LICENSE.txt`。
- cubing.js 0.66.1，MPL-2.0 或 GPL-3.0-or-later；Three.js 0.187.0、React 19.3.1 和 Vite 8.3.8，MIT；RxJS 7.8.2，Apache-2.0。依赖版本及完整性记录在 `pnpm-lock.yaml`，安装包包含各自的许可证。

本项目代码由 XuShuxi 编写，按 GPL-3.0-or-later 提供。
