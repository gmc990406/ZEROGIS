---
name: zerogis-performance-qa
description: Validate correctness, large GDB performance, cancellation, WebView2 UI and release quality of migrated ZEROGIS GIS functions. Use before marking a migration complete or publishing any feature.
---
# 真实GIS性能/交付验收
先读 `docs/ZEROGIS_移植架构与强制约束_v1.md` 和 `docs/ZEROGIS_单功能移植工单模板.md`。性能验收必须使用**已授权的真实样本**，所有压测中间物统一 ZERO-Data/work；不在原始GDB生成索引或更新记录，除非单独批准。

## 四级验证
1. **静态/单测**：manifest schema、命令命名空间/注册冲突、权限、取消、C++返回协议、GIS几何/CRS/字段正确性、异常/空结果。
2. **集成**：真实前端按钮到受保护API再到Native C++，校验与参考输出独立对比；3种用户状态（未登录/已登录/会话过期），插件卸载/重启测试。
3. **性能**：注明机器/CPU/内存、显示器刷新率与是否远控、源文件大小、要素数、格式、CRS、冷/热缓存；记录首响应、整图完成、p50/p95、UI点击延迟、CPU和RSS、队列与GDAL槽、503/504、取消旧epoch延迟，输出准确要素计数。同时按 `docs/高帧率渲染与交互性能规范.md` 核查：硬件 WebGL 未降级、无热路径 `toDataURL` / `preserveDrawingBuffer:true`、单帧耗时满足 90fps（≤11.1ms）/ 120fps（≤8.33ms）预算，高刷直连环境实测稳定 ≥90fps。
4. **交付**：Node `node tests/test_extensions.js`，Python `python -B -m unittest discover -s tests -p test_*.py`，WPF Release build、Native项目构建与实际WebView2可视化。两主题、恢复/最大化、不挡任务栏、Ribbon单行、属性表交互、任务中心状态、诊断只有一个日志权威。

## 必须提供
可复现命令及退出码、数据规模及可分享的测试指纹、数值误差、截图、失败原因与回退包；无法测试的条件应写清楚，而非声明通过。未经实际验证不要写“无503/不卡顿/准确率100%”。

## 注意
`200` 条可能只是单请求批次上限，不是图层可见总量；稳定FID与空间过滤/旧任务取消仍是核心约束。任务中心和GDAL池不可私自并发扩容。
