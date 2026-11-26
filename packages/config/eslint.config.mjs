import { nodeConfig } from './eslint/node.mjs';

export default nodeConfig({ tsconfigRootDir: import.meta.dirname, typeAware: false });
