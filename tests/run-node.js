// Run all test suites in Node 18+:  node tests/run-node.js
import { run } from './all.js';

const { failed, text } = await run();
console.log(text);
process.exit(failed ? 1 : 0);
