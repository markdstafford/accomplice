import { scratchClient } from './client.mjs';

try {
  const [command, id, value, rank] = process.argv.slice(2);
  const client = await scratchClient();
  const params = { id };
  switch (command) {
    case 'create':
      await client.createScratchItem({
        body: { id, title: value, rank: Number(rank) },
      });
      break;
    case 'title':
      await client.setScratchTitle({ params, body: { title: value } });
      break;
    case 'rank':
      await client.setScratchRank({ params, body: { rank: Number(value) } });
      break;
    case 'hide':
      await client.hideScratchItem({ params });
      break;
    case 'restore':
      await client.restoreScratchItem({ params });
      break;
    default:
      throw new Error('Unknown command');
  }
  console.log('Scratch action committed.');
} catch {
  console.error(
    'Scratch action failed. Use create ID TITLE RANK, title ID TITLE, rank ID RANK, hide ID, or restore ID.',
  );
  process.exitCode = 1;
}
