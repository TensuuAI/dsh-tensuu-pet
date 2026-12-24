/**
 * 用户层配置的持久化读写：单一真源校验 + 临时文件原子替换。
 * @module @tensuuai/dsh-tensuu-pet/host/config-store
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  applyPetConfigPatch,
  defaultPetConfig,
  parsePetConfig,
  type ConfigParseResult,
  type PetConfig,
} from '../shared/config.ts';
import type { HostLogger } from './context.ts';

/** 持久化配置仓储。 */
export class ConfigStore {
  declare private readonly filePath: string;
  declare private readonly logger: HostLogger;
  declare private current: PetConfig;

  constructor(filePath: string, logger: HostLogger) {
    this.filePath = filePath;
    this.logger = logger;
    this.current = this.loadFromDisk();
  }

  /** 读取当前生效的只读配置。 */
  get(): PetConfig {
    return this.current;
  }

  /** 合并局部补丁、校验并原子落盘；失败时保持内存配置不变。 */
  update(rawPatch: unknown): ConfigParseResult {
    const next = applyPetConfigPatch(this.current, rawPatch);
    if (!next.ok) return next;
    try {
      this.writeAtomic(next.config);
      this.current = next.config;
      return next;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`配置保存失败：${message}`);
      return { ok: false, error: { code: 'invalid-config', message: `persist failed: ${message}` } };
    }
  }

  /** 恢复内置默认配置并落盘。 */
  reset(): ConfigParseResult {
    const fallback = defaultPetConfig();
    try {
      this.writeAtomic(fallback);
      this.current = fallback;
      return { ok: true, config: fallback };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`恢复默认配置失败：${message}`);
      return { ok: false, error: { code: 'invalid-config', message: `persist failed: ${message}` } };
    }
  }

  /** 首次启动从磁盘读入配置；缺失或损坏时回落内置默认值。 */
  private loadFromDisk(): PetConfig {
    if (!existsSync(this.filePath)) return defaultPetConfig();
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as unknown;
      const result = parsePetConfig(parsed);
      if (result.ok) return result.config;
      this.logger.warn(`用户配置校验失败，已回落默认值：${result.error.message}`);
      return defaultPetConfig();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`读取用户配置失败，已回落默认值：${message}`);
      return defaultPetConfig();
    }
  }

  /** 写临时文件后 rename，避免进程异常中断留下半成品 JSON。 */
  private writeAtomic(config: PetConfig): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tempPath = `${this.filePath}.tmp-${process.pid}`;
    writeFileSync(tempPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
    renameSync(tempPath, this.filePath);
  }
}
