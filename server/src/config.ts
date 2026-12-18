export function isDemoMode(): boolean {
  if (process.env.DEMO_MODE === 'false') return false;
  if (process.env.DEMO_MODE === 'true') return true;
  return process.env.NODE_ENV !== 'production';
}

export function getSessionSecret(): string {
  return process.env.SESSION_SECRET || 'compostiq-dev-ephemeral-secret-not-for-prod';
}
