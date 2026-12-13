// Electron 的 npm 包没有真正的可执行入口，打包与启动都靠它；这里保持一个空的补丁脚本，
// 免得 postinstall 在装依赖时报错（Windows 上不需要额外步骤）。
