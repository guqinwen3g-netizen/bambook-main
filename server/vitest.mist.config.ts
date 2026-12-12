import { defineConfig, mergeConfig } from 'vitest/config';
import baseConfig from './vitest.config';

const hasPgTests = Boolean(process.env.MIST_PG_CONFLICT_TEST_URL || process.env.MIST_PG_BATCH_TEST_URL);

export default mergeConfig(
  baseConfig,
  defineConfig({
    test: {
      // 无 PG 测试环境变量时 *.pg.test.ts 由各自 describe.skipIf 自动跳过，
      // 全部本地/内存隔离的 Mist 单测使用独立 fork 进程多核并行；
      // 显式开启真实 PG 测试时回退串行，避免多文件争抢同一数据库实例。
      fileParallelism: !hasPgTests,
      pool: 'forks',
      poolOptions: {
        forks: {
          singleFork: false,
          minForks: 1,
          maxForks: hasPgTests ? 1 : 8,
        },
      },
    },
  }),
);
