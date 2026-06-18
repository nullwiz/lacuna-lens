import { PointCloudRenderer } from "./renderer.js";

export class VisualizationEngine {
  constructor(canvas) {
    this.canvas = canvas;
    this.mode = navigator.gpu ? "WebGPU-ready" : "WebGL2";
    this.renderer = new PointCloudRenderer(canvas);
  }

  capabilities() {
    return {
      ...this.renderer.capabilities(),
      preferredBackend: this.mode,
      activeBackend: this.renderer.capabilities().backend,
      note: navigator.gpu
        ? "WebGPU is available. Current MVP uses WebGL2 point sprites until the WebGPU quad renderer lands."
        : "WebGPU is unavailable in this browser. Using WebGL2 fallback."
    };
  }

  get canvasElement() {
    return this.renderer.canvas;
  }

  setData(analysis) {
    const lod = analysis.lod || {};
    this.renderer.setData(analysis.positions, analysis.colors, analysis.neighborGraph);
    return lod;
  }

  updateColors(colors) {
    this.renderer.updateColors(colors);
  }

  setPointSize(size) {
    this.renderer.setPointSize(size);
  }

  setTheme(theme) {
    this.renderer.setTheme(theme);
  }

  fit() {
    this.renderer.fit();
  }

  pick(clientX, clientY, maxDistance) {
    return this.renderer.pick(clientX, clientY, maxDistance);
  }

  setSelected(index) {
    this.renderer.setSelected(index);
  }
}
