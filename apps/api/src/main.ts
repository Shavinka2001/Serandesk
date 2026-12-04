import { Logger } from '@nestjs/common';
import { createApp } from './app.factory.js';

async function bootstrap() {
  const app = await createApp();

  const port = Number(process.env.PORT ?? 4000);
  await app.listen(port);

  new Logger('Bootstrap').log(`SeranDesk API listening on http://localhost:${port}/api`);
}

await bootstrap();
