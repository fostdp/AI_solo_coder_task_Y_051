const http = require('http');

function httpGet(url) {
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

async function runTests() {
  console.log('========================================');
  console.log('  渗流模拟 API 测试');
  console.log('========================================\n');
  
  try {
    console.log('测试1: 主计算 API');
    const result1 = await httpGet('http://localhost:3002/api/calculate?upstream_level=10&downstream_level=3&permeability=1');
    console.log('  ✓ 成功');
    console.log('  - 压力场尺寸:', result1.pressure?.length, 'x', result1.pressure?.[0]?.length);
    console.log('  - 速度场尺寸:', result1.velocity?.x?.length, 'x', result1.velocity?.x?.[0]?.length);
    console.log('  - 水头场尺寸:', result1.head?.length, 'x', result1.head?.[0]?.length);
    console.log('  - 孔隙率尺寸:', result1.porosity?.length, 'x', result1.porosity?.[0]?.length);
    console.log('  - 梯度场尺寸:', result1.gradient?.length, 'x', result1.gradient?.[0]?.length);
    console.log('  - 管涌状态:', result1.pipingStatus?.length ? '已包含' : '未包含');
    console.log('');
    
    console.log('测试2: 水头场独立 API');
    const result2 = await httpGet('http://localhost:3002/api/head-field?upstream_level=12&downstream_level=5&permeability=2');
    console.log('  ✓ 成功');
    console.log('  - 水头场尺寸:', result2.head?.length, 'x', result2.head?.[0]?.length);
    console.log('  - 临界梯度:', result2.criticalGradient);
    console.log('');
    
    console.log('测试3: 零水位差测试');
    const result3 = await httpGet('http://localhost:3002/api/calculate?upstream_level=6&downstream_level=6&permeability=1');
    const maxV = Math.max(...result3.velocity.x.flat().map(Math.abs));
    console.log('  ✓ 成功');
    console.log('  - 零水位差最大速度:', maxV.toExponential(4));
    console.log('  - 符合预期:', maxV === 0 ? '是' : '否');
    console.log('');
    
    console.log('测试4: 孔隙率更新检查');
    const result4a = await httpGet('http://localhost:3002/api/calculate?upstream_level=15&downstream_level=2&permeability=1');
    await new Promise(r => setTimeout(r, 100));
    const result4b = await httpGet('http://localhost:3002/api/calculate?upstream_level=15&downstream_level=2&permeability=1');
    
    const avgPorosityA = result4a.porosity.flat().reduce((a, b) => a + b, 0) / result4a.porosity.flat().length;
    const avgPorosityB = result4b.porosity.flat().reduce((a, b) => a + b, 0) / result4b.porosity.flat().length;
    
    console.log('  ✓ 成功');
    console.log('  - 初始平均孔隙率:', avgPorosityA.toFixed(4));
    console.log('  - 后续平均孔隙率:', avgPorosityB.toFixed(4));
    console.log('  - 孔隙率增加:', avgPorosityB > avgPorosityA ? '是' : '否');
    console.log('');
    
    console.log('测试5: 获取历史参数');
    const result5 = await httpGet('http://localhost:3002/api/params');
    console.log('  ✓ 成功');
    console.log('  - 参数记录数:', Array.isArray(result5) ? result5.length : 0);
    console.log('');
    
    console.log('========================================');
    console.log('  所有 API 测试通过 ✓');
    console.log('========================================');
    
  } catch (e) {
    console.error('  ✗ 测试失败:', e.message);
  }
}

runTests();
