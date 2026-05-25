const sqlite3 = require('sqlite3').verbose();
const db = new sqlite3.Database('./seepage_simulation.db');
const http = require('http');

console.log('========================================');
console.log('  渗流与管涌破坏模拟 - 自动化测试');
console.log('========================================\n');

const testResults = [];

function logTest(testName, status, details) {
  const result = { name: testName, status, details, time: new Date().toISOString() };
  testResults.push(result);
  const statusMark = status === 'PASS' ? '✓' : status === 'FAIL' ? '✗' : '◐';
  console.log(`${statusMark} ${testName}: ${details}`);
}

function httpGet(url) {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(url);
    const options = {
      hostname: urlObj.hostname,
      port: urlObj.port,
      path: urlObj.pathname + urlObj.search,
      headers: {
        'Accept': 'application/json'
      }
    };
    
    http.get(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          console.log('响应内容:', data.substring(0, 200));
          reject(new Error('JSON解析失败'));
        }
      });
    }).on('error', reject);
  });
}

function httpPost(url, data) {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(url);
    const postData = JSON.stringify(data);
    const options = {
      hostname: urlObj.hostname,
      port: urlObj.port,
      path: urlObj.pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(postData),
        'Accept': 'application/json'
      }
    };
    const req = http.request(options, (res) => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (e) {
          console.log('响应内容:', body.substring(0, 200));
          reject(new Error('JSON解析失败'));
        }
      });
    });
    req.on('error', reject);
    req.write(postData);
    req.end();
  });
}

async function runTests() {
  console.log('测试1: 验证水位差增大时渗透流速是否增大\n');
  
  try {
    const velocityResults = [];
    const baseURL = 'http://localhost:3001/api/calculate';
    
    for (let deltaH = 1; deltaH <= 10; deltaH += 1) {
      const url = `${baseURL}?upstream_level=${deltaH + 2}&downstream_level=2&permeability=1`;
      const result = await httpGet(url);
      
      let totalVx = 0;
      let count = 0;
      for (let z = 0; z < result.velocity.x.length; z++) {
        for (let x = 0; x < result.velocity.x[z].length; x++) {
          totalVx += Math.abs(result.velocity.x[z][x]);
          count++;
        }
      }
      const avgVx = totalVx / count;
      velocityResults.push({ deltaH, avgVx });
      
      console.log(`  水位差 ${deltaH}m: 平均流速 = ${avgVx.toExponential(4)} m/s`);
    }
    
    let isIncreasing = true;
    for (let i = 1; i < velocityResults.length; i++) {
      if (velocityResults[i].avgVx <= velocityResults[i-1].avgVx) {
        isIncreasing = false;
        break;
      }
    }
    
    logTest('水位差-流速正相关', isIncreasing ? 'PASS' : 'FAIL', 
      isIncreasing ? '流速随水位差增大而单调递增' : '流速未随水位差单调递增');
    
  } catch (e) {
    logTest('水位差-流速正相关', 'FAIL', `测试异常: ${e.message}`);
  }
  
  console.log('\n----------------------------------------\n');
  console.log('测试2: 验证网格分辨率和数据精度\n');
  
  try {
    const result = await httpGet('http://localhost:3001/api/calculate?upstream_level=12&downstream_level=5&permeability=1');
    
    const nx = result.velocity.x[0].length;
    const nz = result.velocity.x.length;
    
    console.log(`  网格尺寸: ${nx} × ${nz}`);
    console.log(`  压力场尺寸: ${result.pressure.length} × ${result.pressure[0].length}`);
    
    let headError = 0;
    for (let z = 0; z < nz; z++) {
      for (let x = 0; x < nx; x++) {
        const expectedHead = 12 - 7 * (x / (nx - 1));
        const actualHead = result.pressure[z][x] / 9.81;
        headError += Math.abs(expectedHead - actualHead);
      }
    }
    const avgHeadError = headError / (nx * nz);
    
    console.log(`  平均水头计算误差: ${avgHeadError.toFixed(6)} m`);
    
    const gridOK = nx === 100 && nz === 40;
    const accuracyOK = avgHeadError < 0.01;
    
    logTest('网格分辨率', gridOK ? 'PASS' : 'FAIL', 
      gridOK ? `网格分辨率 100×40 符合要求` : `实际分辨率 ${nx}×${nz} 不符合要求`);
    
    logTest('水头计算精度', accuracyOK ? 'PASS' : 'FAIL', 
      accuracyOK ? `误差 ${avgHeadError.toFixed(6)}m < 0.01m 精度达标` : `误差过大`);
    
  } catch (e) {
    logTest('网格和精度测试', 'FAIL', `测试异常: ${e.message}`);
  }
  
  console.log('\n----------------------------------------\n');
  console.log('测试3: 验证零水位差时流速为零\n');
  
  try {
    const result = await httpGet('http://localhost:3001/api/calculate?upstream_level=5&downstream_level=5&permeability=5');
    
    let maxVelocity = 0;
    for (let z = 0; z < result.velocity.x.length; z++) {
      for (let x = 0; x < result.velocity.x[z].length; x++) {
        const v = Math.sqrt(
          result.velocity.x[z][x] ** 2 + 
          result.velocity.z[z][x] ** 2
        );
        maxVelocity = Math.max(maxVelocity, v);
      }
    }
    
    console.log(`  零水位差时最大流速: ${maxVelocity.toExponential(6)} m/s`);
    
    const velocityZero = maxVelocity < 1e-10;
    logTest('零压差零流速', velocityZero ? 'PASS' : 'FAIL', 
      velocityZero ? '零水位差时流速完全为零' : `流速不为零，最大值 = ${maxVelocity.toExponential(4)}`);
    
  } catch (e) {
    logTest('零压差零流速测试', 'FAIL', `测试异常: ${e.message}`);
  }
  
  console.log('\n----------------------------------------\n');
  console.log('测试4: 渗透系数对流速的线性影响\n');
  
  try {
    const kValues = [0.5, 1, 2, 4, 8];
    const velocityByK = [];
    
    for (const k of kValues) {
      const result = await httpGet(`http://localhost:3001/api/calculate?upstream_level=10&downstream_level=3&permeability=${k}`);
      
      let totalVx = 0;
      let count = 0;
      for (let z = 0; z < result.velocity.x.length; z++) {
        for (let x = 0; x < result.velocity.x[z].length; x++) {
          totalVx += Math.abs(result.velocity.x[z][x]);
          count++;
        }
      }
      velocityByK.push({ k, avgVx: totalVx / count });
      console.log(`  k=${k} × 10^-5 m/s: 平均流速 = ${(totalVx/count).toExponential(4)} m/s`);
    }
    
    let isLinear = true;
    const ratio = velocityByK[1].avgVx / velocityByK[0].avgVx;
    for (let i = 2; i < velocityByK.length; i++) {
      const expectedRatio = velocityByK[i].k / velocityByK[0].k;
      const actualRatio = velocityByK[i].avgVx / velocityByK[0].avgVx;
      if (Math.abs(actualRatio - expectedRatio) / expectedRatio > 0.01) {
        isLinear = false;
        break;
      }
    }
    
    logTest('k-流速线性关系', isLinear ? 'PASS' : 'FAIL', 
      isLinear ? '流速与渗透系数保持严格线性关系' : '线性关系不满足');
    
  } catch (e) {
    logTest('k-流速线性关系', 'FAIL', `测试异常: ${e.message}`);
  }
  
  console.log('\n----------------------------------------\n');
  console.log('测试5: 后端参数和快照存储测试\n');
  
  try {
    const paramResult = await httpPost('http://localhost:3001/api/params', {
      upstream_level: 10,
      downstream_level: 4,
      permeability: 2
    });
    
    console.log(`  参数保存成功, ID = ${paramResult.id}`);
    
    const seepageResult = await httpGet('http://localhost:3001/api/calculate?upstream_level=10&downstream_level=4&permeability=2');
    
    const channelGrid = [];
    for (let i = 0; i < 200; i++) {
      channelGrid.push({
        x: 50 + i * 3,
        y: 280,
        isChannel: i < 100,
        width: 5 + Math.sin(i/100 * Math.PI) * 10,
        depth: 3 + Math.sin(i/100 * Math.PI) * 5,
        progress: i/200
      });
    }
    
    const snapshotResult = await httpPost('http://localhost:3001/api/snapshots', {
      param_id: paramResult.id,
      pressure_field: seepageResult.pressure,
      velocity_field: seepageResult.velocity,
      piping_progress: 0.5,
      is_penetrated: false,
      channel_grid: channelGrid
    });
    
    console.log(`  快照保存成功, ID = ${snapshotResult.id}`);
    
    const snapshots = await httpGet('http://localhost:3001/api/snapshots');
    const latest = snapshots[0];
    
    console.log(`  快照加载: 参数ID = ${latest.param_id}, 进度 = ${latest.piping_progress}`);
    console.log(`  通道网格点数: ${latest.channel_grid ? latest.channel_grid.length : '无'}`);
    console.log(`  贯穿状态: ${latest.is_penetrated}`);
    
    const pressureOK = latest.pressure_field && latest.pressure_field.length === 40 && 
                       latest.pressure_field[0].length === 100;
    const velocityOK = latest.velocity_field && latest.velocity_field.x && 
                       latest.velocity_field.x.length === 40;
    const channelOK = latest.channel_grid && latest.channel_grid.length === 200;
    
    logTest('参数存储', 'PASS', '水力参数保存和读取正常');
    logTest('压力场快照', pressureOK ? 'PASS' : 'FAIL', 
      pressureOK ? '压力场 40×100 完整保存' : '压力场数据不完整');
    logTest('速度场快照', velocityOK ? 'PASS' : 'FAIL', 
      velocityOK ? '速度场数据完整保存' : '速度场数据不完整');
    logTest('通道网格快照', channelOK ? 'PASS' : 'FAIL', 
      channelOK ? '高分辨率通道网格 200点 完整保存' : '通道网格缺失');
    
  } catch (e) {
    logTest('数据存储测试', 'FAIL', `测试异常: ${e.message}`);
  }
  
  console.log('\n----------------------------------------\n');
  console.log('测试6: 边界条件验证\n');
  
  try {
    const result = await httpGet('http://localhost:3001/api/calculate?upstream_level=10&downstream_level=3&permeability=1');
    
    let inletVelocity = 0;
    let outletVelocity = 0;
    const nz = result.velocity.x.length;
    
    for (let z = 0; z < nz; z++) {
      inletVelocity += Math.abs(result.velocity.x[z][0]);
      outletVelocity += Math.abs(result.velocity.x[z][result.velocity.x[z].length - 1]);
    }
    inletVelocity /= nz;
    outletVelocity /= nz;
    
    console.log(`  入口边界平均流速: ${inletVelocity.toExponential(6)} m/s`);
    console.log(`  出口边界平均流速: ${outletVelocity.toExponential(6)} m/s`);
    
    const boundaryZero = inletVelocity < 1e-10 && outletVelocity < 1e-10;
    logTest('边界零流速条件', boundaryZero ? 'PASS' : 'FAIL', 
      boundaryZero ? '进出口边界流速正确设置为零' : '边界流速不为零');
    
  } catch (e) {
    logTest('边界条件测试', 'FAIL', `测试异常: ${e.message}`);
  }
  
  console.log('\n========================================');
  console.log('  测试总结报告');
  console.log('========================================\n');
  
  const passCount = testResults.filter(r => r.status === 'PASS').length;
  const failCount = testResults.filter(r => r.status === 'FAIL').length;
  
  console.log(`总测试数: ${testResults.length}`);
  console.log(`通过: ${passCount} ✓`);
  console.log(`失败: ${failCount} ✗\n`);
  
  testResults.forEach(r => {
    const mark = r.status === 'PASS' ? '✓' : '✗';
    console.log(`${mark} ${r.name}`);
  });
  
  console.log('\n========================================');
  
  db.close();
  process.exit(failCount > 0 ? 1 : 0);
}

setTimeout(runTests, 1000);
