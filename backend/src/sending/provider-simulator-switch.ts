import { stagingOnlySwitch } from '../staging-only';

// D1: the staging provider simulator's switch. Kept apart from the simulator so the shared
// provider code can consult it without import cycles.
export const PROVIDER_SIMULATOR_SWITCH = 'STAGING_PROVIDER_SIMULATOR';
/** Placeholder management credential used only while the simulator is active. It is not a real key:
 *  if it ever reached the real provider, the provider would reject it. */
export const SIMULATOR_MANAGEMENT_KEY = 're_staging_simulator_no_provider';
export const providerSimulator = (env: NodeJS.ProcessEnv = process.env) => stagingOnlySwitch(PROVIDER_SIMULATOR_SWITCH, env);
