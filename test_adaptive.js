const http = require('http');

async function httpGet(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          resolve(data);
        }
      });
    }).on('error', reject);
  });
}

async function httpPost(url, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(JSON.stringify(body))
      }
    }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          resolve(data);
        }
      });
    });
    req.on('error', reject);
    req.write(JSON.stringify(body));
    req.end();
  });
}

async function runTests() {
  console.log('========================================');
  console.log('  自适应网格细化系统测试');
  console.log('========================================\n');

  try {
    console.log('测试1: 边界条件验证');
    const result1 = await httpGet('http://localhost:3002/api/calculate?upstream_level=10&downstream_level=3&permeability=1');
    console.log('  ✓ 成功返回数据');
    
    const inletVelocities = result1.velocity.x.map(row => row[0]);
    const outletVelocities = result1.velocity.x.map(row => row[row.length - 1]);
    const inletAllZero = inletVelocities.every(v => Math.abs(v) < 1e-10);
    const outletAllZero = outletVelocities.every(v => Math.abs(v) < 1e-10);
    
    console.log('  - 入口边界速度全为0:', inletAllZero ? '✓ PASS' : '✗ FAIL');
    console.log('  - 出口边界速度全为0:', outletAllZero ? '✓ PASS' : '✗ FAIL');
    console.log('');

    console.log('测试2: 零水位差边界条件');
    const result2 = await httpGet('http://localhost:3002/api/calculate?upstream_level=5&downstream_level=5&permeability=1');
    console.log('  ✓ 成功返回数据');
    
    const allVelocities = result2.velocity.x.flat();
    const maxVelocity = Math.max(...allVelocities.map(Math.abs));
    
    console.log('  - 最大速度:', maxVelocity.toExponential(4));
    console.log('  - 零流验证:', maxVelocity < 1e-10 ? '✓ PASS' : '✗ FAIL');
    console.log('');

    console.log('测试3: 自适应网格状态接口');
    const result3 = await httpGet('http://localhost:3002/api/grid-stats');
    console.log('  ✓ 成功返回数据');
    console.log('  - 总节点数:', result3.totalNodes);
    console.log('  - 细化比例:', result3.refinementRatio.toFixed(2) + 'x');
    console.log('  - 平均孔隙率:', result3.averagePorosity.toFixed(3));
    console.log('');

    console.log('测试4: 管涌通道自适应细化');
    const result4 = await httpPost('http://localhost:3002/api/adaptive-calculate', {
      upstream_level: 15,
      downstream_level: 2,
      permeability: 2
    });
    console.log('  ✓ 成功返回数据');
    console.log('  - 网格统计:', result4.gridStats);
    console.log('  - 通道节点数:', result4.channelNodeCount);
    console.log('  - 基础网格:', result4.baseNX + '×' + result4.baseNZ);
    console.log('  - 精细网格:', result4.fineNX + '×' + result4.fineNZ);
    console.log('');

    console.log('测试5: 质量守恒验证');
    const result5 = await httpGet('http://localhost:3002/api/calculate?upstream_level=12&downstream_level=4&permeability=1');
    const totalInflow = result5.velocity.x.reduce((sum, row) => sum + Math.abs(row[1]), 0);
    const totalOutflow = result5.velocity.x.reduce((sum, row) => sum + Math.abs(row[row.length - 2]), 0);
    const conservationRatio = Math.abs(totalInflow - totalOutflow) / totalInflow;
    
    console.log('  - 总流入速度:', totalInflow.toExponential(4));
    console.log('  - 总流出速度:', totalOutflow.toExponential(4));
    console.log('  - 质量守恒误差:', (conservationRatio * 100).toFixed(2) + '%');
    console.log('  - 守恒验证:', conservationRatio < 0.01 ? '✓ PASS' : '✗ FAIL');
    console.log('');

    console.log('测试6: 孔隙率分布');
    const porosities = result1.porosity.flat();
    const minP = Math.min(...porosities);
    const maxP = Math.max(...porosities);
    const avgP = porosities.reduce((a, b) => a + b, 0) / porosities.length;
    
    console.log('  - 最小孔隙率:', minP.toFixed(3));
    console.log('  - 最大孔隙率:', maxP.toFixed(3));
    console.log('  - 平均孔隙率:', avgP.toFixed(3));
    console.log('  - 范围验证:', minP >= 0.35 && maxP <= 0.8 ? '✓ PASS' : '✗ FAIL');
    console.log('');

    console.log('========================================');
    console.log('  所有测试完成 ✓');
    console.log('========================================');

  } catch (e) {
    console.error('测试失败:', e.message);
    console.error(e.stack);
  }
}

runTests();
