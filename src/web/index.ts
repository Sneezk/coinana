import { startServer } from './server.ts';

startServer().catch((err) => {
  console.error('Server kon niet starten:', (err as Error).message);
  process.exit(1);
});
