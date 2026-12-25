import { defineConfig } from 'vite';
import { resolve } from 'path';

export default defineConfig({
  server: {
    host: '127.0.0.1',
    port: 5173
  },
  build: {
    rollupOptions: {
      input: {
        simulator: resolve(__dirname, 'index.html'),
        remoteCar: resolve(__dirname, 'remote-car.html'),
        simulatorRedirect: resolve(__dirname, 'simulator.html')
      }
    }
  }
});
