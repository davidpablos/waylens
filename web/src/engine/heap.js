/**
 * Typed binary min-heap backed by Float64Array + Uint32Array.
 * Avoids per-push JS object allocations so Dijkstra / A* / CH run with near-zero GC pressure.
 */
export class MinHeap {
  constructor(initialCapacity = 1024) {
    this.cap = Math.max(64, initialCapacity);
    this.keys = new Float64Array(this.cap);
    this.vals = new Uint32Array(this.cap);
    this.size = 0;
  }

  clear() {
    this.size = 0;
  }

  peekKey() {
    return this.size > 0 ? this.keys[0] : Infinity;
  }

  push(key, val) {
    if (this.size >= this.cap) {
      const nextCap = this.cap * 2;
      const nextKeys = new Float64Array(nextCap);
      const nextVals = new Uint32Array(nextCap);
      nextKeys.set(this.keys);
      nextVals.set(this.vals);
      this.keys = nextKeys;
      this.vals = nextVals;
      this.cap = nextCap;
    }
    let i = this.size++;
    const keys = this.keys;
    const vals = this.vals;
    keys[i] = key;
    vals[i] = val;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p] <= keys[i]) break;
      const tk = keys[p];
      const tv = vals[p];
      keys[p] = keys[i];
      vals[p] = vals[i];
      keys[i] = tk;
      vals[i] = tv;
      i = p;
    }
  }

  pop() {
    const val = this.vals[0];
    const key = this.keys[0];
    this.size--;
    if (this.size > 0) {
      const keys = this.keys;
      const vals = this.vals;
      const n = this.size;
      keys[0] = keys[n];
      vals[0] = vals[n];
      let i = 0;
      while (true) {
        const l = (i << 1) + 1;
        const r = l + 1;
        let s = i;
        if (l < n && keys[l] < keys[s]) s = l;
        if (r < n && keys[r] < keys[s]) s = r;
        if (s === i) break;
        const tk = keys[i];
        const tv = vals[i];
        keys[i] = keys[s];
        vals[i] = vals[s];
        keys[s] = tk;
        vals[s] = tv;
        i = s;
      }
    }
    return { key, val };
  }
}
