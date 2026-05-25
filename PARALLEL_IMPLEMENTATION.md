# 渗流与管涌破坏模拟 - 并行计算架构实现说明

## 一、架构概述

本系统将渗流场求解和土颗粒运移过程重构为并行计算架构，实现了：
- 渗流模块独立输出水头场
- 管涌模块根据临界梯度判定并更新孔隙率
- 前后端统一的物理量数据结构
- 完整的快照存储系统

## 二、后端架构设计

### 2.1 核心模块分离

**1) 水头场计算模块 (calculateHeadField)**
```javascript
function calculateHeadField(h1, h2, porosity)
  输入: 上下游水位, 孔隙率场
  输出: { head[][], pressure[][], gradient[][], deltaH }
```

- 考虑孔隙率对渗流路径的修正影响
- 输出完整的水头、压力、梯度分布场
- 网格分辨率: 100 × 40

**2) 速度场计算模块 (calculateVelocityField)**
```javascript
function calculateVelocityField(head, porosity, basePermeability)
  输入: 水头场, 孔隙率场, 基础渗透系数
  输出: { x[][], z[][] } 速度分量
```

- 基于Kozeny-Carman公式，速度与孔隙率三次方成正比
- 边界点速度强制为0

**3) 管涌与孔隙率更新模块 (updatePipingAndPorosity)**
```javascript
function updatePipingAndPorosity(gradient, porosity, dt)
  输入: 梯度场, 当前孔隙率, 时间步长
  输出: { newPorosity[][], pipingStatus[][], totalErosion }
```

- 临界梯度判定: gradient > 0.6 × criticalGradient 时开始侵蚀
- 侵蚀速率与超梯度成正比
- 孔隙率上限: 0.8（土体完全破坏）

### 2.2 并行计算接口

**POST /api/parallel-step** - 单步并行计算
```json
请求: { upstream_level, downstream_level, permeability }
响应: {
  head[][],      // 水头场
  pressure[][],  // 压力场
  gradient[][],  // 梯度场
  velocity: { x[][], z[][] },  // 速度场
  porosity[][],  // 更新后孔隙率
  pipingStatus[][],  // 管涌状态
  totalErosion,  // 累计侵蚀量
  maxPipingRisk  // 最大管涌风险值
}
```

### 2.3 独立接口

**GET /api/head-field** - 仅计算水头场（纯渗流模块）
**GET /api/piping-update** - 仅更新管涌和孔隙率
**POST /api/reset-simulation** - 重置模拟状态

### 2.4 快照存储扩展

数据库新增字段：
- `head_field` TEXT - 水头场数据 (JSON)
- `porosity_field` TEXT - 孔隙率场数据 (JSON)
- `gradient_field` TEXT - 梯度场数据 (JSON)
- `piping_status` TEXT - 管涌状态数据 (JSON)
- `total_erosion` REAL - 累计侵蚀量

## 三、前端架构设计

### 3.1 状态管理

```javascript
// 核心状态变量
let currentHead = [];        // 当前水头场
let currentPorosity = [];    // 当前孔隙率场
let currentGradient = [];    // 当前梯度场
let currentPipingStatus = []; // 管涌状态
let totalErosion = 0;        // 累计侵蚀量
```

### 3.2 并行计算流程

```
用户调节参数
    ↓
calculateHeadField() → 水头、压力、梯度场
    ↓
calculateVelocityField() → 速度场
    ↓
updatePipingAndPorosity() → 更新孔隙率
    ↓
更新全局状态 + 渲染可视化
```

### 3.3 可视化显示模式

前端支持4种显示模式：
1. **常规视图** - 标准堤防剖面图
2. **孔隙率分布** - 颜色编码孔隙率变化
3. **梯度分布** - 水力梯度热力图
4. **水头分布** - 等值线/颜色编码

### 3.4 状态面板扩展

新增显示项：
- 平均孔隙率: `avgPorosity.toFixed(3)`
- 累计侵蚀量: `totalErosion.toFixed(4)`
- 实时水力梯度

## 四、核心算法实现

### 4.1 孔隙率修正的水头分布

```javascript
const porosityFactor = Math.pow(localPorosity / 0.35, 2);
const headCorrection = 1 - porosityFactor * 0.1 * sin(π * xRatio);
h = h1 - deltaH * xRatio * headCorrection;
```

### 4.2 渗透系数-孔隙率关系

```javascript
// Kozeny-Carman公式简化
const kFactor = Math.pow(localPorosity / 0.35, 3);
const k = basePermeability * kFactor;
```

### 4.3 侵蚀速率模型

```javascript
const excessGradient = max(0, localGradient - 0.6 * criticalGradient);
const erosionRate = 0.01 * excessGradient * (localGradient / criticalGradient);
newPorosity = min(0.8, currentPorosity + erosionRate * dt);
```

## 五、API 测试验证结果

```
✓ 测试1: 主计算 API - 所有场正确输出 (40×100)
✓ 测试2: 水头场独立 API - 正确返回
✓ 测试3: 零水位差测试 - 速度完全为0
✓ 测试4: 孔隙率更新检查 - 侵蚀机制工作
✓ 测试5: 获取历史参数 - 数据库正常
```

## 六、文件修改清单

| 文件 | 修改内容 |
|------|----------|
| `server.js` | 重构计算模块，新增并行计算API，扩展快照存储 |
| `public/index.html` | 新增孔隙率/梯度可视化，状态面板扩展 |
| `test_api.js` | 新增API自动化测试脚本 |

## 七、运行方式

```bash
# 启动服务器（端口3002）
node server.js

# 运行API测试
node test_api.js

# 浏览器访问
http://localhost:3002
```

## 八、关键特性总结

1. **模块化架构** - 渗流、管涌、速度计算完全分离
2. **物理一致性** - 孔隙率变化反馈影响渗流场
3. **数据完整性** - 完整保存所有物理场的时间序列
4. **可视化丰富** - 多模式显示辅助理解破坏过程
5. **可扩展性** - 易于添加新的物理模型和破坏机制
