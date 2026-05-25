class AdaptiveGridNode {
  constructor(x, z, size, level = 0) {
    this.x = x;
    this.z = z;
    this.size = size;
    this.level = level;
    this.isLeaf = true;
    this.children = [];
    this.data = {
      head: 0,
      pressure: 0,
      velocity: { x: 0, z: 0 },
      porosity: 0.35,
      gradient: 0,
      pipingRisk: 0,
      erosionRate: 0
    };
  }

  split() {
    if (!this.isLeaf) return;
    const halfSize = this.size / 2;
    const levels = [
      [0, 0], [halfSize, 0],
      [0, halfSize], [halfSize, halfSize]
    ];
    for (const [dx, dz] of levels) {
      this.children.push(new AdaptiveGridNode(
        this.x + dx, this.z + dz, halfSize, this.level + 1
      ));
    }
    this.isLeaf = false;
  }

  merge() {
    if (this.isLeaf) return;
    for (const child of this.children) {
      child.merge();
    }
    const avgData = {};
    for (const key of Object.keys(this.children[0].data)) {
      if (typeof this.children[0].data[key] === 'object') {
        avgData[key] = {};
        for (const subKey of Object.keys(this.children[0].data[key])) {
          avgData[key][subKey] = this.children.reduce((sum, c) => sum + c.data[key][subKey], 0) / 4;
        }
      } else {
        avgData[key] = this.children.reduce((sum, c) => sum + c.data[key], 0) / 4;
      }
    }
    this.data = avgData;
    this.children = [];
    this.isLeaf = true;
  }

  getLeafNodes() {
    if (this.isLeaf) return [this];
    let leaves = [];
    for (const child of this.children) {
      leaves = leaves.concat(child.getLeafNodes());
    }
    return leaves;
  }

  getNodeAt(x, z) {
    if (this.isLeaf) {
      if (x >= this.x && x < this.x + this.size &&
          z >= this.z && z < this.z + this.size) {
        return this;
      }
      return null;
    }
    for (const child of this.children) {
      const result = child.getNodeAt(x, z);
      if (result) return result;
    }
    return null;
  }
}

class AdaptiveSeepageGrid {
  constructor(width, height, baseSize = 20) {
    this.width = width;
    this.height = height;
    this.baseSize = baseSize;
    this.maxLevel = 4;
    this.refinementThreshold = 0.3;
    this.coarseningThreshold = 0.1;
    this.root = new AdaptiveGridNode(0, 0, Math.max(width, height));
    this.initializeCoarseGrid();
  }

  initializeCoarseGrid() {
    const nodes = this.root.getLeafNodes();
    for (const node of nodes) {
      if (node.x < this.width && node.z < this.height) {
        node.data.porosity = 0.35;
      }
    }
  }

  refineBasedOnPipingRisk(pipingRiskField) {
    const leaves = this.root.getLeafNodes();
    for (const node of leaves) {
      if (node.level >= this.maxLevel) continue;
      const gridX = Math.floor(node.x / this.baseSize);
      const gridZ = Math.floor(node.z / this.baseSize);
      let maxRisk = 0;
      if (pipingRiskField[gridZ] && pipingRiskField[gridZ][gridX] !== undefined) {
        maxRisk = pipingRiskField[gridZ][gridX];
      }
      if (maxRisk > this.refinementThreshold) {
        node.split();
      }
    }
  }

  coarsenLowRiskRegions(pipingRiskField) {
    const leaves = this.root.getLeafNodes();
    const parentMap = new Map();
    for (const node of leaves) {
      if (node.level === 0) continue;
      const parentKey = `${Math.floor(node.x / (node.size * 2))},${Math.floor(node.z / (node.size * 2))}`;
      if (!parentMap.has(parentKey)) parentMap.set(parentKey, []);
      parentMap.get(parentKey).push(node);
    }
    for (const [, siblings] of parentMap) {
      if (siblings.length === 4) {
        const avgRisk = siblings.reduce((sum, n) => sum + n.data.pipingRisk, 0) / 4;
        if (avgRisk < this.coarseningThreshold && siblings[0].level > 1) {
          const parent = this.findParentOf(siblings[0]);
          if (parent) parent.merge();
        }
      }
    }
  }

  findParentOf(node) {
    const search = (current) => {
      if (current.isLeaf) return null;
      if (current.children.includes(node)) return current;
      for (const child of current.children) {
        const result = search(child);
        if (result) return result;
      }
      return null;
    };
    return search(this.root);
  }

  interpolateFromCoarse(coarseData, coarseNX, coarseNZ) {
    const leaves = this.root.getLeafNodes();
    for (const node of leaves) {
      const cx = Math.floor(node.x / this.baseSize);
      const cz = Math.floor(node.z / this.baseSize);
      const clampedCX = Math.min(cx, coarseNX - 1);
      const clampedCZ = Math.min(cz, coarseNZ - 1);
      if (coarseData[clampedCZ] && coarseData[clampedCZ][clampedCX] !== undefined) {
        if (typeof coarseData[clampedCZ][clampedCX] === 'object') {
          for (const key of Object.keys(coarseData[clampedCZ][clampedCX])) {
            if (node.data[key] !== undefined) {
              node.data[key] = coarseData[clampedCZ][clampedCX][key];
            }
          }
        } else {
          node.data.head = coarseData[clampedCZ][clampedCX];
        }
      }
    }
  }

  interpolateVelocity(velocityField, nx, nz) {
    const leaves = this.root.getLeafNodes();
    for (const node of leaves) {
      const cx = Math.min(Math.floor(node.x / this.baseSize), nx - 1);
      const cz = Math.min(Math.floor(node.z / this.baseSize), nz - 1);
      if (velocityField.x && velocityField.x[cz] && velocityField.x[cz][cx] !== undefined) {
        node.data.velocity.x = velocityField.x[cz][cx];
        node.data.velocity.z = velocityField.z[cz][cx];
      }
    }
  }

  getRefinedField(fieldType) {
    const leaves = this.root.getLeafNodes();
    const result = [];
    const fineNX = Math.floor(this.width / (this.baseSize / Math.pow(2, this.maxLevel - 1)));
    const fineNZ = Math.floor(this.height / (this.baseSize / Math.pow(2, this.maxLevel - 1)));
    for (let z = 0; z < fineNZ; z++) {
      result[z] = [];
      for (let x = 0; x < fineNX; x++) {
        const worldX = x * this.baseSize / Math.pow(2, this.maxLevel - 1);
        const worldZ = z * this.baseSize / Math.pow(2, this.maxLevel - 1);
        const node = this.root.getNodeAt(worldX, worldZ);
        if (node) {
          if (fieldType === 'velocity') {
            result[z][x] = { ...node.data.velocity };
          } else {
            result[z][x] = node.data[fieldType];
          }
        } else {
          result[z][x] = fieldType === 'velocity' ? { x: 0, z: 0 } : 0;
        }
      }
    }
    return result;
  }

  getStatistics() {
    const leaves = this.root.getLeafNodes();
    const levelCounts = {};
    let maxRisk = 0;
    let avgPorosity = 0;
    for (const node of leaves) {
      levelCounts[node.level] = (levelCounts[node.level] || 0) + 1;
      maxRisk = Math.max(maxRisk, node.data.pipingRisk);
      avgPorosity += node.data.porosity;
    }
    avgPorosity /= leaves.length;
    return {
      totalNodes: leaves.length,
      levelDistribution: levelCounts,
      maxPipingRisk: maxRisk,
      averagePorosity: avgPorosity,
      refinementRatio: leaves.length / Math.ceil(this.width / this.baseSize) / Math.ceil(this.height / this.baseSize)
    };
  }

  getChannelNodes() {
    const leaves = this.root.getLeafNodes();
    return leaves.filter(node => node.data.pipingRisk > this.refinementThreshold);
  }
}

class BoundaryConditionSolver {
  constructor(nx, nz) {
    this.nx = nx;
    this.nz = nz;
    this.boundaryTypes = {
      inlet: 'dirichlet',
      outlet: 'dirichlet',
      top: 'neumann',
      bottom: 'neumann'
    };
  }

  applyBoundaryConditions(field, upstreamH, downstreamH, type = 'head') {
    const result = JSON.parse(JSON.stringify(field));
    for (let z = 0; z < this.nz; z++) {
      result[z][0] = type === 'head' ? upstreamH : 0;
      result[z][this.nx - 1] = type === 'head' ? downstreamH : 0;
    }
    for (let x = 0; x < this.nx; x++) {
      if (x > 0 && x < this.nx - 1) {
        result[0][x] = result[1][x];
        result[this.nz - 1][x] = result[this.nz - 2][x];
      }
    }
    return result;
  }

  applyVelocityBoundaryConditions(velocity, porosity, permeability) {
    const result = {
      x: JSON.parse(JSON.stringify(velocity.x)),
      z: JSON.parse(JSON.stringify(velocity.z))
    };
    for (let z = 0; z < this.nz; z++) {
      result.x[z][0] = 0;
      result.z[z][0] = 0;
      result.x[z][this.nx - 1] = 0;
      result.z[z][this.nx - 1] = 0;
    }
    for (let x = 0; x < this.nx; x++) {
      result.x[0][x] = 0;
      result.z[0][x] = 0;
      result.x[this.nz - 1][x] = 0;
      result.z[this.nz - 1][x] = 0;
    }
    return result;
  }

  enforceConservation(velocity, deltaH, permeability) {
    let totalInflow = 0;
    let totalOutflow = 0;
    for (let z = 0; z < this.nz; z++) {
      const inletV = -permeability * deltaH / this.nx;
      totalInflow += Math.abs(inletV);
      totalOutflow += Math.abs(velocity.x[z][this.nx - 1]);
    }
    if (totalOutflow > 0 && Math.abs(totalInflow - totalOutflow) / totalInflow > 0.01) {
      const correctionFactor = totalInflow / totalOutflow;
      for (let z = 0; z < this.nz; z++) {
        for (let x = 0; x < this.nx; x++) {
          velocity.x[z][x] *= correctionFactor;
        }
      }
    }
    return velocity;
  }

  applyNoSlipCondition(velocity, solidMask) {
    const result = {
      x: JSON.parse(JSON.stringify(velocity.x)),
      z: JSON.parse(JSON.stringify(velocity.z))
    };
    for (let z = 0; z < this.nz; z++) {
      for (let x = 0; x < this.nx; x++) {
        if (solidMask[z] && solidMask[z][x]) {
          result.x[z][x] = 0;
          result.z[z][x] = 0;
          if (x > 0) {
            result.x[z][x - 1] *= 0.5;
            result.z[z][x - 1] *= 0.5;
          }
          if (x < this.nx - 1) {
            result.x[z][x + 1] *= 0.5;
            result.z[z][x + 1] *= 0.5;
          }
        }
      }
    }
    return result;
  }
}

module.exports = {
  AdaptiveSeepageGrid,
  BoundaryConditionSolver
};
