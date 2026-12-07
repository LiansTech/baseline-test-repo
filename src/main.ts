import { createApp, DEMO_SEED } from './app.ts';

const port = Number(process.env.PORT ?? 3000);

createApp({ seed: DEMO_SEED }).server.listen(port, () => {
  console.log(`orders-service listening on http://localhost:${port}`);
});
