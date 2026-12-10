import type { Config } from "tailwindcss";
const config: Config = { content: ["./src/**/*.{ts,tsx}"], theme: { extend: { colors: { ink: "#17191f", paper: "#f7f6f2", accent: "#7657e8" } } }, plugins: [] };
export default config;
