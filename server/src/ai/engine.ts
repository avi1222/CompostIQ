import type { BatchRow, SettingsRow, SlotRow, UnitRow } from '../types.js';

export interface MaturityEstimate {
  scorePct: number;
  isEstimate: true;
  label: 'Estimate';
  stageAssessment: string;
  reasons: string[];
  supportingData: {
    ageDays: number;
    peakTempC: number;
    currentTempC: number;
    currentMoisturePct: number;
    stirEventsCount: number;
    thermophilicSanitized: boolean;
  };
}

export interface DetectedAnomaly {
  code: string;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  reason: string;
  recommendation: string;
  recommendedAction?: {
    type: 'WATER_SPRAY' | 'DRY_LEAF_DOSE' | 'STIR' | 'NEEM_MIST' | 'INSPECT';
    amount?: number;
    unit?: string;
  };
  supportingData: Record<string, string | number | boolean>;
}

export interface CompostOutputPrediction {
  isEstimate: true;
  label: 'Estimate';
  predictedCompostKg: number;
  evaporatedWaterKg: number;
  biogenicCo2Kg: number;
  sievedRejectsKg: number;
  ratiosUsed: {
    compostYieldRatio: number;
    waterEvapRatio: number;
    co2RespRatio: number;
    rejectsRatio: number;
  };
}

export interface BuyerRecommendation {
  buyerId: string;
  buyerName: string;
  location: string;
  matchScorePct: number;
  isEstimate: true;
  indicativePricePerKg: number;
  reason: string;
}

export interface ICompostIntelligenceEngine {
  readonly engineId: string;
  estimateMaturity(input: {
    batch: BatchRow;
    currentTempC: number;
    currentMoisturePct: number;
    stirEventsCount: number;
  }): MaturityEstimate;

  detectAnomalies(input: {
    unit: UnitRow;
    slot: SlotRow;
    nowMs?: number;
  }): DetectedAnomaly[];

  predictCompostOutput(startingWeightKg: number, settings: SettingsRow): CompostOutputPrediction;

  recommendBuyersAndPrice(input: {
    availableKg: number;
    maturityEstimatePct: number;
    peakTempC: number;
    buyers: Array<{ id: string; name: string; location: string | null }>;
  }): {
    isEstimate: true;
    label: 'Estimate';
    indicativePricePerKg: number;
    priceRationale: string;
    recommendations: BuyerRecommendation[];
  };
}

export class RuleBasedCompostEngine implements ICompostIntelligenceEngine {
  readonly engineId = 'rule-based-v1';

  estimateMaturity(input: {
    batch: BatchRow;
    currentTempC: number;
    currentMoisturePct: number;
    stirEventsCount: number;
  }): MaturityEstimate {
    const { batch, currentTempC, currentMoisturePct, stirEventsCount } = input;
    const ageDays = batch.age_days;
    const peakTempC = Math.max(batch.peak_temp_c, currentTempC);
    const thermophilicSanitized = peakTempC >= 55;

    // 1. Age component (up to 45 pts over 21 days)
    const agePts = Math.min(45, (ageDays / 21) * 45);

    // 2. Thermophilic sanitization proof (up to 25 pts if >=55C reached)
    const thermoPts = peakTempC >= 60 ? 25 : peakTempC >= 55 ? 20 : Math.max(5, (peakTempC / 55) * 15);

    // 3. Temperature stabilization during curing (up to 15 pts)
    let stabPts = 8;
    if (ageDays >= 14) {
      stabPts = currentTempC <= 38 ? 15 : currentTempC <= 45 ? 10 : 4;
    } else if (currentTempC >= 45 && currentTempC <= 65) {
      stabPts = 12;
    }

    // 4. Moisture stability in optimal 42–60% band (up to 10 pts)
    let moistPts = 5;
    if (currentMoisturePct >= 42 && currentMoisturePct <= 60) {
      moistPts = 10;
    } else if (currentMoisturePct >= 35 && currentMoisturePct <= 65) {
      moistPts = 6;
    } else {
      moistPts = 2;
    }

    // 5. Aeration/stirring regularity (up to 5 pts)
    const stirPts = Math.min(5, stirEventsCount >= 2 ? 5 : stirEventsCount * 2.5);

    const rawScore = Math.round(agePts + thermoPts + stabPts + moistPts + stirPts);
    const scorePct = Math.max(5, Math.min(99, rawScore));

    const reasons: string[] = [];
    reasons.push(
      `Age ${ageDays} day(s) toward 21-day curing minimum (${Math.round(agePts)}/45 pts).`
    );
    reasons.push(
      thermophilicSanitized
        ? `Peak temperature reached ${peakTempC.toFixed(1)}°C (≥55°C pathogen & weed-seed sanitization achieved).`
        : `Peak temperature ${peakTempC.toFixed(1)}°C has not yet reached the 55°C thermophilic threshold.`
    );
    reasons.push(
      currentMoisturePct >= 42 && currentMoisturePct <= 60
        ? `Moisture at ${currentMoisturePct.toFixed(1)}% is inside the ideal 42–60% microbial band.`
        : `Moisture at ${currentMoisturePct.toFixed(1)}% is outside the ideal 42–60% band.`
    );
    if (ageDays >= 14 && currentTempC <= 38) {
      reasons.push(`Core temperature cooled to ${currentTempC.toFixed(1)}°C, indicating biological stabilization.`);
    }

    let stageAssessment = 'Early thermophilic breakdown';
    if (scorePct >= 90 && ageDays >= 21) {
      stageAssessment = 'Estimated mature humus — eligible for operator inspection & harvest unlock';
    } else if (ageDays >= 8) {
      stageAssessment = 'Passive curing in progress — fungal stabilization';
    } else if (ageDays >= 6) {
      stageAssessment = 'Upper sifting phase (8mm SS304 sieve active)';
    }

    return {
      scorePct,
      isEstimate: true,
      label: 'Estimate',
      stageAssessment,
      reasons,
      supportingData: {
        ageDays,
        peakTempC: Number(peakTempC.toFixed(1)),
        currentTempC: Number(currentTempC.toFixed(1)),
        currentMoisturePct: Number(currentMoisturePct.toFixed(1)),
        stirEventsCount,
        thermophilicSanitized,
      },
    };
  }

  detectAnomalies(input: {
    unit: UnitRow;
    slot: SlotRow;
    nowMs?: number;
  }): DetectedAnomaly[] {
    const { unit, slot } = input;
    const nowMs = input.nowMs ?? Date.now();
    const anomalies: DetectedAnomaly[] = [];

    // 1. Sensor fault check
    const invalidTemp = slot.temp_c <= -50 || slot.temp_c > 110;
    const invalidMoisture = slot.moisture_pct < 0 || slot.moisture_pct > 100;
    if (slot.fault_code === 'SENSOR_FAULT' || invalidTemp || invalidMoisture) {
      anomalies.push({
        code: 'SENSOR_FAULT',
        severity: 'critical',
        title: `Sensor Fault on Slot ${slot.slot_number}`,
        reason: `DS18B20 / capacitive probe returned out-of-range telemetry (${slot.temp_c}°C, ${slot.moisture_pct}%).`,
        recommendation: 'Inspect gold-plated pogo-pin dock and CD74HC4067 mux connection; automated watering paused.',
        recommendedAction: { type: 'INSPECT' },
        supportingData: {
          slotNumber: slot.slot_number,
          tempC: slot.temp_c,
          moisturePct: slot.moisture_pct,
          source: slot.source,
        },
      });
      return anomalies;
    }

    // 2. Stale / disconnected check (>30 min since reading in real_device mode, or explicit STALE_DEVICE)
    const lastMs = Date.parse(slot.last_reading_at);
    const ageMin = Number.isFinite(lastMs) ? (nowMs - lastMs) / 60000 : 0;
    if (slot.fault_code === 'STALE_DEVICE' || (slot.source === 'real_device' && ageMin > 30)) {
      anomalies.push({
        code: 'STALE_DEVICE',
        severity: 'warning',
        title: `Stale / Disconnected Sensor on Slot ${slot.slot_number}`,
        reason: `No telemetry received for ${Math.round(ageMin)} minutes (threshold: 30 min).`,
        recommendation: 'Check ESP32-S3 Wi-Fi link and local LittleFS buffer sync.',
        recommendedAction: { type: 'INSPECT' },
        supportingData: {
          slotNumber: slot.slot_number,
          minutesSinceReading: Math.round(ageMin),
          lastReadingAt: slot.last_reading_at,
        },
      });
    }

    // 3. Motor overcurrent / jam
    if (slot.fault_code === 'MOTOR_JAM' || slot.motor_current_a > 4.5) {
      anomalies.push({
        code: 'MOTOR_OVERCURRENT',
        severity: 'critical',
        title: `Paddle Motor Overcurrent on Slot ${slot.slot_number}`,
        reason: `ACS712 measured ${slot.motor_current_a.toFixed(1)} A (>4.5 A safety threshold), indicating obstruction.`,
        recommendation: 'Auto-reverse triggered. Open service door to clear hard shell/wedge before resuming.',
        recommendedAction: { type: 'INSPECT' },
        supportingData: {
          slotNumber: slot.slot_number,
          motorCurrentA: slot.motor_current_a,
          thresholdA: 4.5,
        },
      });
    }

    // 4. Overheating (>68°C kills beneficial microbes)
    if (slot.temp_c > 68) {
      anomalies.push({
        code: 'OVERHEATING',
        severity: 'critical',
        title: `Overheating Alert on Slot ${slot.slot_number} (${slot.temp_c.toFixed(1)}°C)`,
        reason: `Core temperature ${slot.temp_c.toFixed(1)}°C exceeds 68°C safe thermophilic ceiling, risking beneficial microbe die-off.`,
        recommendation: 'Trigger controlled aeration stir (45s) and light 150 ml cooling mist; verify exhaust fan airflow.',
        recommendedAction: { type: 'STIR', amount: 45, unit: 'sec' },
        supportingData: {
          slotNumber: slot.slot_number,
          tempC: slot.temp_c,
          safeMaxC: 68,
        },
      });
    } else if (slot.day_in_cycle >= 2 && slot.day_in_cycle <= 5 && slot.temp_c < 35) {
      anomalies.push({
        code: 'LOW_THERMOPHILIC_HEAT',
        severity: 'warning',
        title: `Low Microbial Activity on Slot ${slot.slot_number} (${slot.temp_c.toFixed(1)}°C)`,
        reason: `Day ${slot.day_in_cycle} temperature is ${slot.temp_c.toFixed(1)}°C (expected 45–65°C during active phase).`,
        recommendation: 'Stir for 45s to restore oxygen and check moisture balance.',
        recommendedAction: { type: 'STIR', amount: 45, unit: 'sec' },
        supportingData: {
          slotNumber: slot.slot_number,
          dayInCycle: slot.day_in_cycle,
          tempC: slot.temp_c,
        },
      });
    }

    // 5. Moisture too dry (<40%)
    if (slot.moisture_pct < 40) {
      const deficit = 50 - slot.moisture_pct;
      const ml = Math.min(250, Math.max(80, Math.round(deficit * 12)));
      anomalies.push({
        code: 'TOO_DRY',
        severity: 'warning',
        title: `Low Moisture on Slot ${slot.slot_number} (${slot.moisture_pct.toFixed(1)}%)`,
        reason: `Moisture dropped to ${slot.moisture_pct.toFixed(1)}% (<40% threshold), slowing bacterial decomposition.`,
        recommendation: `Spray ${ml} ml controlled water mist, then recheck capacitive moisture sensor.`,
        recommendedAction: { type: 'WATER_SPRAY', amount: ml, unit: 'ml' },
        supportingData: {
          slotNumber: slot.slot_number,
          moisturePct: slot.moisture_pct,
          recommendedWaterMl: ml,
          waterTankPct: unit.water_tank_pct,
        },
      });
    }

    // 6. Moisture too wet (>65%) -> Overhead Dry-Leaf Hopper dosing
    if (slot.moisture_pct > 65) {
      const excess = slot.moisture_pct - 55;
      const grams = Math.min(600, Math.max(150, Math.round(excess * 20)));
      anomalies.push({
        code: 'TOO_WET',
        severity: 'warning',
        title: `High Moisture on Slot ${slot.slot_number} (${slot.moisture_pct.toFixed(1)}%)`,
        reason: `Moisture at ${slot.moisture_pct.toFixed(1)}% (>65% threshold) risks anaerobic pockets and foul odor.`,
        recommendation: `Release ${grams} g dry leaves from Overhead Carbon Hopper and run gentle stir + airflow.`,
        recommendedAction: { type: 'DRY_LEAF_DOSE', amount: grams, unit: 'g' },
        supportingData: {
          slotNumber: slot.slot_number,
          moisturePct: slot.moisture_pct,
          recommendedDryLeavesG: grams,
          hopperPct: unit.dry_leaf_hopper_pct,
        },
      });
    }

    // 7. Day 7 trapped sieve rejects reminder
    if (slot.day_in_cycle >= 6 && slot.trapped_rejects_kg > 0) {
      anomalies.push({
        code: 'SIEVE_SWEEP_DUE',
        severity: slot.day_in_cycle === 7 ? 'warning' : 'info',
        title: `Sieve Rejects Pending Sweep on Slot ${slot.slot_number}`,
        reason: `${slot.trapped_rejects_kg.toFixed(2)} kg non-compostable material trapped above the 8mm SS304 sieve.`,
        recommendation: 'Sweep trapped plastics/glass into Front Dry Waste Bay before next 24h rotation.',
        recommendedAction: { type: 'INSPECT' },
        supportingData: {
          slotNumber: slot.slot_number,
          trappedRejectsKg: slot.trapped_rejects_kg,
          description: slot.trapped_rejects_desc ?? 'Non-compostable rejects',
        },
      });
    }

    return anomalies;
  }

  predictCompostOutput(startingWeightKg: number, settings: SettingsRow): CompostOutputPrediction {
    const compost = Number((startingWeightKg * settings.compost_yield_ratio).toFixed(2));
    const evap = Number((startingWeightKg * settings.water_evap_ratio).toFixed(2));
    const co2 = Number((startingWeightKg * settings.co2_resp_ratio).toFixed(2));
    const rejects = Number((startingWeightKg * settings.rejects_ratio).toFixed(2));

    return {
      isEstimate: true,
      label: 'Estimate',
      predictedCompostKg: compost,
      evaporatedWaterKg: evap,
      biogenicCo2Kg: co2,
      sievedRejectsKg: rejects,
      ratiosUsed: {
        compostYieldRatio: settings.compost_yield_ratio,
        waterEvapRatio: settings.water_evap_ratio,
        co2RespRatio: settings.co2_resp_ratio,
        rejectsRatio: settings.rejects_ratio,
      },
    };
  }

  recommendBuyersAndPrice(input: {
    availableKg: number;
    maturityEstimatePct: number;
    peakTempC: number;
    buyers: Array<{ id: string; name: string; location: string | null }>;
  }) {
    const basePrice = 24;
    const thermoBonus = input.peakTempC >= 58 ? 3 : input.peakTempC >= 55 ? 2 : 0;
    const maturityBonus = input.maturityEstimatePct >= 92 ? 2 : 0;
    const indicativePricePerKg = basePrice + thermoBonus + maturityBonus;

    const priceRationale = `Indicative ₹${indicativePricePerKg}/kg (₹${basePrice} base + ₹${thermoBonus} thermophilic sanitization ≥55°C + ₹${maturityBonus} high maturity estimate ${input.maturityEstimatePct}%).`;

    const recommendations: BuyerRecommendation[] = input.buyers.map((b, idx) => ({
      buyerId: b.id,
      buyerName: b.name,
      location: b.location ?? 'Local Mumbai Region',
      matchScorePct: Math.max(76, 95 - idx * 7),
      isEstimate: true,
      indicativePricePerKg,
      reason: `High demand for 8mm-sifted pathogen-free compost (${input.availableKg.toFixed(1)} kg ready) within local delivery radius.`,
    }));

    return {
      isEstimate: true as const,
      label: 'Estimate' as const,
      indicativePricePerKg,
      priceRationale,
      recommendations,
    };
  }
}

export const defaultAiEngine: ICompostIntelligenceEngine = new RuleBasedCompostEngine();
