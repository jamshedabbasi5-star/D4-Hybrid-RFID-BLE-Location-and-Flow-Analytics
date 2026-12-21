import { registerHooks } from 'node:module';

// Set before any server imports so every test worker has its own disposable SQLite database.
process.env.AIOT_DB_PATH = ':memory:';

// Production TypeScript uses .js specifiers for ESM. Resolve those to source
// files for Node's built-in test runner on Node 22.15+ and newer LTS releases.
registerHooks({
  resolve(id, context, next) {
    try {
      return next(id, context);
    } catch (error) {
      if (error.code !== 'ERR_MODULE_NOT_FOUND' || !id.startsWith('.')) throw error;
      return next(id.replace(/\.js$/, '') + '.ts', context);
    }
  },
});
