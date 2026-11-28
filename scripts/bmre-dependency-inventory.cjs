// Compare two physical execution copies or check one before and after tests.
const { inventoryDependenciesConcurrent } = require('./lib/bmre-dependency-inventory.cjs');

if (process.argv.length < 3 || process.argv.length > 4 || (process.argv.length === 4 && !/^[a-f0-9]{64}$/.test(process.argv[3]))) {
  console.error('Usage: node scripts/bmre-dependency-inventory.cjs <execution-source> [expected-inventory-sha256]');
  process.exitCode = 1;
} else {
  (async () => {
    const { inventory, digest } = await inventoryDependenciesConcurrent(process.argv[2], {
      deadline: Date.now() + 15 * 60 * 1000,
      onProgress: (count) => console.error(`Dependency files scanned: ${count}`),
    });
    if (process.argv[3] && digest !== process.argv[3]) throw new Error('Dependency inventory differs from the pinned digest');
    console.log(JSON.stringify({ inventorySha256: digest, files: inventory.files.length, roots: inventory.roots, links: inventory.links,
      qualification: 'Local installed bytes and confined workspace links only; parent module resolution, source, package provenance, lifecycle, native runtime and device are not attested.' }, null, 2));
  })().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
