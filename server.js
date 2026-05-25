const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const cors = require('cors');
const bodyParser = require('body-parser');
const path = require('path');
const { AdaptiveSeepageGrid, BoundaryConditionSolver } = require('./adaptive_grid');

const app = express();
const PORT = 3002;

let adaptiveGrid = null;
let boundarySolver = null;
let useAdaptiveGrid = true;

app.use(cors());
app.use(bodyParser.json());
app.use(express.static(path.join(__dirname, 'public')));

const db = new sqlite3.Database('./seepage_simulation.db', (err) => {
  if (err) {
    console.error('数据库连接错误:', err.message);
  } else {
    console.log('已连接到SQLite数据库');
    initDatabase();
  }
});

function initDatabase() {
  db.run(`CREATE TABLE IF NOT EXISTS hydraulic_params (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    upstream_level REAL NOT NULL,
    downstream_level REAL NOT NULL,
    permeability REAL NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS seepage_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    param_id INTEGER,
    pressure_field TEXT NOT NULL,
    velocity_field TEXT NOT NULL,
    piping_progress REAL DEFAULT 0,
    is_penetrated INTEGER DEFAULT 0,
    channel_grid TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (param_id) REFERENCES hydraulic_params(id)
  )`);

  db.all(`PRAGMA table_info(seepage_snapshots)`, [], (err, rows) => {
    const hasIsPenetrated = rows.some(r => r.name === 'is_penetrated');
    const hasChannelGrid = rows.some(r => r.name === 'channel_grid');
    
    if (!hasIsPenetrated) {
      db.run(`ALTER TABLE seepage_snapshots ADD COLUMN is_penetrated INTEGER DEFAULT 0`);
    }
    if (!hasChannelGrid) {
      db.run(`ALTER TABLE seepage_snapshots ADD COLUMN channel_grid TEXT`);
    }
  });
}

app.post('/api/params', (req, res) => {
  const { upstream_level, downstream_level, permeability } = req.body;
  
  db.run(
    `INSERT INTO hydraulic_params (upstream_level, downstream_level, permeability)
     VALUES (?, ?, ?)`,
    [upstream_level, downstream_level, permeability],
    function(err) {
      if (err) {
        res.status(500).json({ error: err.message });
        return;
      }
      res.json({ id: this.lastID, upstream_level, downstream_level, permeability });
    }
  );
});

app.get('/api/params', (req, res) => {
  db.all(`SELECT * FROM hydraulic_params ORDER BY created_at DESC LIMIT 10`, [], (err, rows) => {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }
    res.json(rows);
  });
});

app.post('/api/snapshots', (req, res) => {
  const { 
    param_id, pressure_field, velocity_field, piping_progress, 
    is_penetrated, channel_grid, head_field, porosity_field, 
    gradient_field, piping_status, total_erosion 
  } = req.body;
  
  db.run(
    `INSERT INTO seepage_snapshots (param_id, pressure_field, velocity_field, piping_progress, is_penetrated, channel_grid, head_field, porosity_field, gradient_field, piping_status, total_erosion)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      param_id, 
      JSON.stringify(pressure_field), 
      JSON.stringify(velocity_field), 
      piping_progress || 0, 
      is_penetrated ? 1 : 0, 
      JSON.stringify(channel_grid || []),
      JSON.stringify(head_field || []),
      JSON.stringify(porosity_field || []),
      JSON.stringify(gradient_field || []),
      JSON.stringify(piping_status || []),
      total_erosion || 0
    ],
    function(err) {
      if (err) {
        res.status(500).json({ error: err.message });
        return;
      }
      res.json({ id: this.lastID });
    }
  );
});

app.get('/api/snapshots', (req, res) => {
  db.all(`SELECT s.*, p.upstream_level, p.downstream_level, p.permeability
          FROM seepage_snapshots s
          JOIN hydraulic_params p ON s.param_id = p.id
          ORDER BY s.created_at DESC LIMIT 20`, [], (err, rows) => {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }
    const result = rows.map(row => ({
      ...row,
      pressure_field: JSON.parse(row.pressure_field),
      velocity_field: JSON.parse(row.velocity_field),
      is_penetrated: row.is_penetrated === 1,
      channel_grid: row.channel_grid ? JSON.parse(row.channel_grid) : null,
      head_field: row.head_field ? JSON.parse(row.head_field) : null,
      porosity_field: row.porosity_field ? JSON.parse(row.porosity_field) : null,
      gradient_field: row.gradient_field ? JSON.parse(row.gradient_field) : null,
      piping_status: row.piping_status ? JSON.parse(row.piping_status) : null
    }));
    res.json(result);
  });
});

const nx = 100;
const nz = 40;
const dx = 1;
const dz = 1;
const minDeltaH = 0.01;
const criticalGradient = 0.8;

let globalPorosity = [];
let globalHead = [];
let isSimulationRunning = false;

function initSimulationState() {
  globalPorosity = [];
  globalHead = [];
  for (let i = 0; i < nz; i++) {
    globalPorosity[i] = [];
    globalHead[i] = [];
    for (let j = 0; j < nx; j++) {
      globalPorosity[i][j] = 0.35;
      globalHead[i][j] = 0;
    }
  }
}
initSimulationState();

function calculateHeadField(h1, h2, porosity) {
  const deltaH = h1 - h2;
  const head = [];
  const pressure = [];
  const gradient = [];
  const minDeltaH = 0.01;
  
  for (let i = 0; i < nz; i++) {
    head[i] = [];
    pressure[i] = [];
    gradient[i] = [];
    
    for (let j = 0; j < nx; j++) {
      const xRatio = j / (nx - 1);
      const localPorosity = porosity[i][j];
      const porosityFactor = Math.pow(localPorosity / 0.35, 2);
      const headCorrection = 1 - porosityFactor * 0.1 * Math.sin(Math.PI * xRatio);
      
      let h = Math.abs(deltaH) > minDeltaH 
        ? h1 - deltaH * xRatio * headCorrection
        : (h1 + h2) / 2;
      h = Math.max(h, h2);
      
      head[i][j] = h;
      pressure[i][j] = h * 9.81;
      
      if (j < nx - 1) {
        const nextRatio = (j + 1) / (nx - 1);
        const nextHeadCorr = 1 - porosityFactor * 0.1 * Math.sin(Math.PI * nextRatio);
        const nextHead = Math.abs(deltaH) > minDeltaH 
          ? h1 - deltaH * nextRatio * nextHeadCorr
          : h;
        gradient[i][j] = Math.abs((h - nextHead) / dx);
      } else {
        gradient[i][j] = gradient[i][j - 1] || 0;
      }
    }
  }
  
  if (!boundarySolver) {
    boundarySolver = new BoundaryConditionSolver(nx, nz);
  }
  const correctedHead = boundarySolver.applyBoundaryConditions(head, h1, h2, 'head');
  const correctedPressure = correctedHead.map(row => row.map(h => h * 9.81));
  
  return { head: correctedHead, pressure: correctedPressure, gradient, deltaH };
}

function calculateVelocityField(head, porosity, basePermeability, deltaH) {
  const velocity = { x: [], z: [] };
  
  for (let i = 0; i < nz; i++) {
    velocity.x[i] = [];
    velocity.z[i] = [];
    
    for (let j = 0; j < nx; j++) {
      const localPorosity = porosity[i][j];
      const kFactor = Math.pow(localPorosity / 0.35, 3);
      const k = basePermeability * kFactor;
      
      let vx = 0;
      let vz = 0;
      
      if (j > 0 && j < nx - 1) {
        const gradX = (head[i][j + 1] - head[i][j - 1]) / (2 * dx);
        vx = -k * gradX;
      }
      
      if (i > 0 && i < nz - 1) {
        const gradZ = (head[i + 1][j] - head[i - 1][j]) / (2 * dz);
        vz = -k * gradZ;
      }
      
      velocity.x[i][j] = vx;
      velocity.z[i][j] = vz;
    }
  }
  
  if (!boundarySolver) {
    boundarySolver = new BoundaryConditionSolver(nx, nz);
  }
  let correctedVelocity = boundarySolver.applyVelocityBoundaryConditions(velocity, porosity, basePermeability);
  if (Math.abs(deltaH) > 0.01) {
    correctedVelocity = boundarySolver.enforceConservation(correctedVelocity, deltaH, basePermeability);
  }
  
  return correctedVelocity;
}

function updatePipingAndPorosity(gradient, porosity, dt = 0.1) {
  const newPorosity = JSON.parse(JSON.stringify(porosity));
  const pipingStatus = [];
  let totalErosion = 0;
  
  for (let i = 0; i < nz; i++) {
    pipingStatus[i] = [];
    
    for (let j = 0; j < nx; j++) {
      const localGradient = gradient[i][j];
      const excessGradient = Math.max(0, localGradient - criticalGradient * 0.6);
      
      if (excessGradient > 0) {
        const erosionRate = 0.01 * excessGradient * (localGradient / criticalGradient);
        newPorosity[i][j] = Math.min(0.8, porosity[i][j] + erosionRate * dt);
        totalErosion += (newPorosity[i][j] - porosity[i][j]);
      }
      
      pipingStatus[i][j] = {
        isEroding: localGradient > criticalGradient * 0.6,
        riskLevel: Math.min(1, localGradient / criticalGradient),
        excessGradient: excessGradient
      };
    }
  }
  
  return {
    newPorosity,
    pipingStatus,
    totalErosion,
    maxPipingRisk: Math.max(...pipingStatus.flat().map(s => s.riskLevel))
  };
}

function runParallelSimulationStep(h1, h2, baseK, currentPorosity) {
  return new Promise((resolve) => {
    const seepageResult = calculateHeadField(h1, h2, currentPorosity);
    const velocity = calculateVelocityField(seepageResult.head, currentPorosity, baseK);
    const pipingResult = updatePipingAndPorosity(seepageResult.gradient, currentPorosity);
    
    resolve({
      head: seepageResult.head,
      pressure: seepageResult.pressure,
      gradient: seepageResult.gradient,
      velocity,
      porosity: pipingResult.newPorosity,
      pipingStatus: pipingResult.pipingStatus,
      totalErosion: pipingResult.totalErosion,
      maxPipingRisk: pipingResult.maxPipingRisk,
      deltaH: seepageResult.deltaH
    });
  });
}

app.get('/api/head-field', (req, res) => {
  const { upstream_level, downstream_level, permeability } = req.query;
  const h1 = parseFloat(upstream_level);
  const h2 = parseFloat(downstream_level);
  const k = parseFloat(permeability);
  
  const result = calculateHeadField(h1, h2, globalPorosity);
  const velocity = calculateVelocityField(result.head, globalPorosity, k);
  
  res.json({
    head: result.head,
    pressure: result.pressure,
    gradient: result.gradient,
    velocity,
    deltaH: result.deltaH,
    criticalGradient
  });
});

app.get('/api/piping-update', (req, res) => {
  const { upstream_level, downstream_level, permeability } = req.query;
  const h1 = parseFloat(upstream_level);
  const h2 = parseFloat(downstream_level);
  const k = parseFloat(permeability);
  
  const seepage = calculateHeadField(h1, h2, globalPorosity);
  const result = updatePipingAndPorosity(seepage.gradient, globalPorosity);
  
  globalPorosity = result.newPorosity;
  
  res.json({
    porosity: result.newPorosity,
    pipingStatus: result.pipingStatus,
    totalErosion: result.totalErosion,
    maxPipingRisk: result.maxPipingRisk,
    criticalGradient
  });
});

app.post('/api/parallel-step', async (req, res) => {
  const { upstream_level, downstream_level, permeability } = req.body;
  const h1 = parseFloat(upstream_level);
  const h2 = parseFloat(downstream_level);
  const k = parseFloat(permeability);
  
  const result = await runParallelSimulationStep(h1, h2, k, globalPorosity);
  globalPorosity = result.porosity;
  
  res.json(result);
});

app.post('/api/reset-simulation', (req, res) => {
  initSimulationState();
  res.json({ success: true, message: '模拟状态已重置' });
});

app.get('/api/calculate', (req, res) => {
  const { upstream_level, downstream_level, permeability } = req.query;
  const h1 = parseFloat(upstream_level);
  const h2 = parseFloat(downstream_level);
  const k = parseFloat(permeability);
  
  const seepage = calculateHeadField(h1, h2, globalPorosity);
  const velocity = calculateVelocityField(seepage.head, globalPorosity, k, seepage.deltaH);
  const piping = updatePipingAndPorosity(seepage.gradient, globalPorosity);
  
  if (useAdaptiveGrid) {
    if (!adaptiveGrid) {
      adaptiveGrid = new AdaptiveSeepageGrid(nx * dx, nz * dz, 5);
    }
    const pipingRiskField = [];
    for (let z = 0; z < nz; z++) {
      pipingRiskField[z] = [];
      for (let x = 0; x < nx; x++) {
        pipingRiskField[z][x] = piping.pipingStatus[z]?.[x]?.riskLevel || 0;
      }
    }
    adaptiveGrid.refineBasedOnPipingRisk(pipingRiskField);
    adaptiveGrid.coarsenLowRiskRegions(pipingRiskField);
    adaptiveGrid.interpolateFromCoarse(seepage.head, nx, nz);
    adaptiveGrid.interpolateVelocity(velocity, nx, nz);
  }
  
  res.json({
    head: seepage.head,
    pressure: seepage.pressure,
    gradient: seepage.gradient,
    velocity,
    porosity: globalPorosity,
    pipingStatus: piping.pipingStatus,
    deltaH: seepage.deltaH,
    actualGradient: seepage.deltaH / (nx * dx),
    criticalGradient,
    pipingRisk: piping.maxPipingRisk,
    totalErosion: piping.totalErosion,
    gridStats: adaptiveGrid ? adaptiveGrid.getStatistics() : null,
    useAdaptiveGrid
  });
});

app.post('/api/adaptive-calculate', async (req, res) => {
  const { upstream_level, downstream_level, permeability } = req.body;
  const h1 = parseFloat(upstream_level);
  const h2 = parseFloat(downstream_level);
  const k = parseFloat(permeability);
  
  if (!adaptiveGrid) {
    adaptiveGrid = new AdaptiveSeepageGrid(nx * dx, nz * dz, 5);
  }
  if (!boundarySolver) {
    boundarySolver = new BoundaryConditionSolver(nx, nz);
  }
  
  const pipingRiskField = [];
  for (let z = 0; z < nz; z++) {
    pipingRiskField[z] = [];
    for (let x = 0; x < nx; x++) {
      const grad = Math.abs(h1 - h2) / nx;
      pipingRiskField[z][x] = Math.min(1, grad / criticalGradient);
    }
  }
  
  adaptiveGrid.refineBasedOnPipingRisk(pipingRiskField);
  
  const baseSeepage = calculateHeadField(h1, h2, globalPorosity);
  adaptiveGrid.interpolateFromCoarse(baseSeepage.head, nx, nz);
  
  const channelNodes = adaptiveGrid.getChannelNodes();
  
  for (const node of channelNodes) {
    const localGrad = Math.abs(h1 - h2) / nx * (1 + 0.5 * node.level);
    node.data.gradient = localGrad;
    
    const excessGradient = Math.max(0, localGrad - criticalGradient * 0.6);
    if (excessGradient > 0) {
      const erosionRate = 0.05 * excessGradient * (localGrad / criticalGradient);
      node.data.porosity = Math.min(0.85, node.data.porosity + erosionRate * 0.1);
      node.data.erosionRate = erosionRate;
    }
    
    const kFactor = Math.pow(node.data.porosity / 0.35, 3);
    node.data.velocity.x = -k * kFactor * (localGrad / dx);
    node.data.pressure = node.data.head * 9.81;
    node.data.pipingRisk = Math.min(1, localGrad / criticalGradient);
  }
  
  const fineHead = adaptiveGrid.getRefinedField('head');
  const finePressure = adaptiveGrid.getRefinedField('pressure');
  const fineVelocity = adaptiveGrid.getRefinedField('velocity');
  const finePorosity = adaptiveGrid.getRefinedField('porosity');
  const fineGradient = adaptiveGrid.getRefinedField('gradient');
  
  res.json({
    head: fineHead,
    pressure: finePressure,
    velocity: {
      x: fineVelocity.map(row => row.map(v => v.x)),
      z: fineVelocity.map(row => row.map(v => v.z))
    },
    porosity: finePorosity,
    gradient: fineGradient,
    gridStats: adaptiveGrid.getStatistics(),
    channelNodeCount: channelNodes.length,
    baseNX: nx,
    baseNZ: nz,
    fineNX: fineHead[0].length,
    fineNZ: fineHead.length
  });
});

app.post('/api/reset-grid', (req, res) => {
  adaptiveGrid = new AdaptiveSeepageGrid(nx * dx, nz * dz, 5);
  res.json({ success: true, message: '自适应网格已重置' });
});

app.get('/api/grid-stats', (req, res) => {
  if (!adaptiveGrid) {
    adaptiveGrid = new AdaptiveSeepageGrid(nx * dx, nz * dz, 5);
  }
  res.json(adaptiveGrid.getStatistics());
});

app.listen(PORT, () => {
    console.log(`服务器运行在 http://localhost:${PORT}`);
});