import { configDefaults, defineConfig } from 'vitest/config';

// .claude/worktrees には別の版の作業コピーが置かれることがあるため、テスト対象から外す。
export default defineConfig({ test: { exclude: [...configDefaults.exclude, '.claude/**'] } });
