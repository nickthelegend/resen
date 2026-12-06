import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
// public/art is listed at build time so the app only references images that exist (restart the dev server after adding art).
// In dev, /api is proxied to the Resen server (agents, Sepolia reads, ENS).
const art = readdirSync(resolve(import.meta.dirname, 'public/art')).filter((f) => /\.(png|webp|jpe?g)$/i.test(f)).sort();
const api = { '/api': { target: 'http://127.0.0.1:4173', changeOrigin: true } };
export default defineConfig({ plugins: [react()], define: { __ART__: JSON.stringify(art) }, server: { port: 5201, strictPort: true, proxy: api }, preview: { port: 5201, strictPort: true, proxy: api } });
