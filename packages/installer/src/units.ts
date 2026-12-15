import { join } from 'node:path';

/** The services' names, as systemd units. A plan saves the names its install uses. */
export interface ServiceUnits {
  engine: string;
  curator: string;
}

/** What a new install names its services. */
export const SERVICE_UNITS: ServiceUnits = { engine: 'remembrancer-engine.service', curator: 'remembrancer-curator.service' };
/** What installs made when the product was called Vault Engine named them, and still do. */
export const FORMER_SERVICE_UNITS: ServiceUnits = { engine: 'vault-engine.service', curator: 'vault-curator.service' };

export const UNIT_DIR = '/etc/systemd/system';

export class UnitError extends Error {
  override readonly name = 'UnitError';
}

export interface ServiceSpec {
  unit: string;
  /** Engine's unit, which Curator's starts after. */
  engineUnit: string;
  user: string;
  nodePath: string;
  repoRoot: string;
  dataDir: string;
  port: number;
}

/** The command a unit starts, as arguments; `ExecStart=` quotes them. */
export function engineCommand(spec: Pick<ServiceSpec, 'nodePath' | 'repoRoot' | 'port'>): string[] {
  return [spec.nodePath, join(spec.repoRoot, 'packages', 'engine', 'dist', 'index.js'), '--transport', 'http', '--port', String(spec.port)];
}

export function curatorCommand(spec: Pick<ServiceSpec, 'nodePath' | 'repoRoot'>): string[] {
  return [spec.nodePath, join(spec.repoRoot, 'packages', 'curator', 'dist', 'server.js')];
}

/**
 * Both services start in the data directory: Curator loads a `.env` from its working
 * directory, and the data directory has none, so a stray file in the checkout never
 * reaches it. The Node binary is pinned because native modules are built for it.
 */
export function renderEngineUnit(spec: ServiceSpec): string {
  return renderUnit({
    description: 'Remembrancer Engine',
    after: ['network-online.target'],
    wants: ['network-online.target'],
    spec,
    command: engineCommand(spec),
    environmentFile: join(spec.dataDir, 'engine.env'),
    service: ['Restart=on-failure', 'RestartSec=10'],
  });
}

export function renderCuratorUnit(spec: ServiceSpec): string {
  return renderUnit({
    description: 'Remembrancer Curator',
    // Curator connects to Engine lazily and reconnects, so Engine's warm-up is fine.
    after: ['network-online.target', spec.engineUnit],
    wants: ['network-online.target', spec.engineUnit],
    spec,
    command: curatorCommand(spec),
    environmentFile: join(spec.dataDir, 'curator.env'),
    service: ['Restart=always', 'RestartSec=5', 'TimeoutStopSec=15'],
  });
}

function renderUnit(input: {
  description: string;
  after: string[];
  wants: string[];
  spec: ServiceSpec;
  command: string[];
  environmentFile: string;
  service: string[];
}): string {
  const { spec } = input;
  if (!/^[a-z_][a-z0-9_-]*\$?$/i.test(spec.user)) throw new UnitError(`cannot run a service as "${spec.user}"`);
  return [
    '# Written by vault-installer.',
    '[Unit]',
    `Description=${input.description}`,
    `After=${input.after.join(' ')}`,
    `Wants=${input.wants.join(' ')}`,
    '',
    '[Service]',
    'Type=simple',
    `User=${spec.user}`,
    `WorkingDirectory=${unitPath(spec.dataDir)}`,
    `EnvironmentFile=${unitPath(input.environmentFile)}`,
    `ExecStart=${input.command.map(execArgument).join(' ')}`,
    ...input.service,
    'NoNewPrivileges=true',
    'PrivateTmp=true',
    'ProtectSystem=full',
    'UMask=0077',
    '',
    '[Install]',
    'WantedBy=multi-user.target',
    '',
  ].join('\n');
}

/** A path setting takes the rest of the line as is; only `%` (a specifier) needs escaping. */
function unitPath(path: string): string {
  if (/[\n\r\0]/.test(path) || path !== path.trim() || path.startsWith('-')) {
    throw new UnitError(`a systemd unit cannot name the path ${JSON.stringify(path)}`);
  }
  return path.replaceAll('%', '%%');
}

/** `ExecStart=` splits on whitespace; quote an argument that needs it. */
function execArgument(argument: string): string {
  if (/[\n\r\0]/.test(argument)) throw new UnitError(`a systemd unit cannot run ${JSON.stringify(argument)}`);
  const escaped = argument.replaceAll('%', '%%').replaceAll('$', '$$$$');
  return /^[A-Za-z0-9_@%+=:,./$-]+$/.test(escaped) ? escaped : `"${escaped.replace(/[\\"]/g, character => `\\${character}`)}"`;
}
