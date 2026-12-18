export type UserRole =
  | 'society_admin'
  | 'operator'
  | 'resident'
  | 'buyer'
  | 'platform_admin';

export type DataSource = 'simulated' | 'real_device';

export type BatchStage = 'Active' | 'Curing' | 'Ready for Harvest' | 'Harvested';

export type InspectionStatus = 'PENDING' | 'PASSED' | 'FAILED';

export type FaultCode =
  | 'NONE'
  | 'DRY_BATCH'
  | 'WET_BATCH'
  | 'OVERHEATING'
  | 'SENSOR_FAULT'
  | 'MOTOR_JAM'
  | 'STALE_DEVICE';

export interface SocietyRow {
  id: string;
  name: string;
  city: string;
  flat_count: number;
  wings_json: string;
  created_at: string;
}

export interface UserRow {
  id: string;
  name: string;
  email: string;
  password_hash: string;
  role: UserRole;
  society_id: string | null;
  flat_number: string | null;
  wing: string | null;
  rfid_tag: string | null;
  location: string | null;
  created_at: string;
}

export interface UnitRow {
  id: string;
  society_id: string;
  name: string;
  device_key: string;
  door_open: number;
  water_tank_pct: number;
  neem_tank_pct: number;
  dry_leaf_hopper_pct: number;
  dry_bay_weight_kg: number;
  metal_caught_count: number;
  metal_caught_kg: number;
  carbon_filter_health_pct: number;
  last_heartbeat_at: string;
  sim_paused: number;
  sim_speed: number;
  sim_clock_iso: string;
  emergency_stop: number;
  emergency_stop_reason: string | null;
  emergency_stop_at: string | null;
  emergency_stop_by: string | null;
  device_meta_json?: string | null;
}

export interface DeviceKeyRow {
  id: string;
  unit_id: string;
  label: string;
  key_prefix: string;
  key_hash: string;
  status: 'ACTIVE' | 'REVOKED';
  created_by: string;
  created_at: string;
  revoked_at: string | null;
  last_used_at: string | null;
}

export type DeviceCommandStatus =
  | 'queued'
  | 'delivered'
  | 'acked'
  | 'executed'
  | 'failed'
  | 'timed_out';

export interface DeviceCommandRow {
  id: string;
  unit_id: string;
  slot_number: number | null;
  command_type: string;
  payload_json: string;
  status: DeviceCommandStatus;
  requested_by: string;
  requested_role: string;
  automated: number;
  created_at: string;
  delivered_at: string | null;
  acked_at: string | null;
  completed_at: string | null;
  expires_at: string;
  result_json: string | null;
}

export type AutopilotMode = 'OFF' | 'ASSIST' | 'AUTO';

export type AutopilotRuleId =
  | 'midnight_shift'
  | 'stir_schedule'
  | 'moisture_control'
  | 'neem_mist'
  | 'sieve_control'
  | 'curing_drawer'
  | 'anomaly_handling'
  | 'marketplace_automation'
  | 'platform_admin_automation';

export interface AutopilotRulesConfig {
  midnight_shift: { enabled: boolean; requireDoorClosed: boolean };
  stir_schedule: { enabled: boolean; youngIntervalHours: number; midIntervalHours: number; lateIntervalHours: number; durationSec: number };
  moisture_control: { enabled: boolean; dryThresholdPct: number; wetThresholdPct: number; defaultWaterMl: number; defaultDryLeafG: number };
  neem_mist: { enabled: boolean; youngIntervalHours: number; lateIntervalHours: number; lowTankAlertPct: number };
  sieve_control: { enabled: boolean; sweepReminderDay: number };
  curing_drawer: { enabled: boolean };
  anomaly_handling: { enabled: boolean; overheatC: number; staleMinutes: number };
  marketplace_automation: { enabled: boolean; autoDraftOnHarvest: boolean; autoProgressOrders: boolean };
  platform_admin_automation: { enabled: boolean; staleDeviceAlertMinutes: number };
}

export interface AutopilotConfigRow {
  unit_id: string;
  mode: AutopilotMode;
  enabled: number;
  manual_pause_minutes: number;
  rules_json: string;
  updated_at: string;
}

export interface AutopilotRunRow {
  id: number;
  unit_id: string;
  slot_number: number | null;
  rule_id: string;
  mode: string;
  dry_run: number;
  status: string;
  inputs_json: string;
  action_json: string;
  result_json: string;
  created_at: string;
  resolved_at: string | null;
}

export interface SlotRow {
  id: string;
  unit_id: string;
  slot_number: number;
  grid_row: number;
  grid_col: number;
  day_in_cycle: number;
  sieve_open: number;
  trapped_rejects_kg: number;
  trapped_rejects_desc: string | null;
  upper_weight_kg: number;
  active_batch_id: string | null;
  lower_drawer_id: string;
  source: DataSource;
  real_override_until: string | null;
  last_reading_at: string;
  temp_c: number;
  moisture_pct: number;
  motor_current_a: number;
  fault_code: FaultCode;
}

export interface DrawerRow {
  id: string;
  unit_id: string;
  drawer_code: string;
  capacity_kg: number;
  current_weight_kg: number;
  fill_pct: number;
  pre_locked: number;
  post_drop_curing_days: number;
  batch_id: string | null;
  unlocked: number;
  last_sift_at: string | null;
}

export interface BatchRow {
  id: string;
  society_id: string;
  unit_id: string;
  slot_number: number | null;
  drawer_id: string | null;
  stage: BatchStage;
  waste_type: string;
  source_label: string;
  starting_weight_kg: number;
  predicted_output_kg: number;
  measured_final_weight_kg: number | null;
  age_days: number;
  peak_temp_c: number;
  created_at: string;
  curing_started_at: string | null;
  ready_at: string | null;
  harvested_at: string | null;
  inspection_status: InspectionStatus;
  inspection_json: string | null;
  operator_approved: number;
  approved_by: string | null;
  approved_at: string | null;
  data_source: DataSource;
}

export interface SettingsRow {
  society_id: string;
  compost_yield_ratio: number;
  water_evap_ratio: number;
  co2_resp_ratio: number;
  rejects_ratio: number;
  co2e_saved_per_kg_waste: number;
  co2e_source_note?: string;
  stir_max_sec: number;
  stir_cooldown_min: number;
  water_max_sec: number;
  water_max_ml_shot: number;
  water_daily_limit_ml: number;
  water_cooldown_min: number;
  dry_leaf_max_sec: number;
  dry_leaf_cooldown_min: number;
  neem_max_sec: number;
  neem_cooldown_min: number;
  motor_overcurrent_amps: number;
  prelock_fill_pct: number;
  min_harvest_age_days: number;
  min_harvest_maturity_pct: number;
}
