/** What Apple Health calls things, and how this Hub stores them (one unit per measure). */

export type Agg = 'sum' | 'avg' | 'point';
export interface MetricDef {
  key: string;
  unit: string;
  agg: Agg;
  label: string;
  group: 'activity' | 'heart' | 'body' | 'vitals' | 'mobility' | 'other';
  /** Apple stores these as a fraction (0.97) with the unit "%". */
  fraction?: boolean;
  /** Which direction is generally "better", only used to word comparisons; never a judgement. */
  digits?: number;
}

const D = (key: string, label: string, unit: string, agg: Agg, group: MetricDef['group'], extra: Partial<MetricDef> = {}): MetricDef => ({ key, label, unit, agg, group, ...extra });

export const QUANTITY: Record<string, MetricDef> = {
  StepCount: D('steps', 'Steps', 'count', 'sum', 'activity'),
  DistanceWalkingRunning: D('walk_run_distance', 'Walking + running distance', 'm', 'sum', 'activity'),
  DistanceCycling: D('cycling_distance', 'Cycling distance', 'm', 'sum', 'activity'),
  ActiveEnergyBurned: D('active_energy', 'Active energy', 'kcal', 'sum', 'activity'),
  BasalEnergyBurned: D('basal_energy', 'Resting energy', 'kcal', 'sum', 'activity'),
  AppleExerciseTime: D('exercise_min', 'Exercise minutes', 'min', 'sum', 'activity'),
  AppleStandTime: D('stand_min', 'Stand minutes', 'min', 'sum', 'activity'),
  FlightsClimbed: D('flights', 'Flights climbed', 'count', 'sum', 'activity'),
  TimeInDaylight: D('daylight_min', 'Time in daylight', 'min', 'sum', 'other'),
  HeartRate: D('heart_rate', 'Heart rate', 'bpm', 'avg', 'heart'),
  RestingHeartRate: D('resting_hr', 'Resting heart rate', 'bpm', 'avg', 'heart'),
  WalkingHeartRateAverage: D('walking_hr', 'Walking heart rate', 'bpm', 'avg', 'heart'),
  HeartRateVariabilitySDNN: D('hrv', 'Heart rate variability (SDNN)', 'ms', 'avg', 'heart'),
  HeartRateRecoveryOneMinute: D('hr_recovery', 'Heart rate recovery (1 min)', 'bpm', 'point', 'heart'),
  VO2Max: D('vo2max', 'Cardio fitness (VO2 max)', 'mL/min·kg', 'point', 'heart'),
  BodyMass: D('weight', 'Weight', 'kg', 'point', 'body'),
  BodyMassIndex: D('bmi', 'Body mass index', 'count', 'point', 'body'),
  BodyFatPercentage: D('body_fat', 'Body fat', '%', 'point', 'body', { fraction: true }),
  LeanBodyMass: D('lean_mass', 'Lean body mass', 'kg', 'point', 'body'),
  Height: D('height', 'Height', 'm', 'point', 'body'),
  WaistCircumference: D('waist', 'Waist circumference', 'm', 'point', 'body'),
  BloodPressureSystolic: D('bp_systolic', 'Blood pressure (top number)', 'mmHg', 'point', 'vitals'),
  BloodPressureDiastolic: D('bp_diastolic', 'Blood pressure (bottom number)', 'mmHg', 'point', 'vitals'),
  OxygenSaturation: D('spo2', 'Blood oxygen', '%', 'avg', 'vitals', { fraction: true }),
  RespiratoryRate: D('resp_rate', 'Breathing rate', 'breaths/min', 'avg', 'vitals'),
  BodyTemperature: D('body_temp', 'Body temperature', 'degC', 'point', 'vitals'),
  AppleSleepingWristTemperature: D('wrist_temp', 'Sleeping wrist temperature', 'degC', 'avg', 'vitals'),
  BloodGlucose: D('glucose', 'Blood glucose', 'mg/dL', 'point', 'vitals'),
  WalkingSpeed: D('walking_speed', 'Walking speed', 'm/s', 'avg', 'mobility'),
  WalkingStepLength: D('step_length', 'Step length', 'm', 'avg', 'mobility'),
  WalkingAsymmetryPercentage: D('walking_asymmetry', 'Walking asymmetry', '%', 'avg', 'mobility', { fraction: true }),
  AppleWalkingSteadiness: D('walking_steadiness', 'Walking steadiness', '%', 'avg', 'mobility', { fraction: true }),
  SixMinuteWalkTestDistance: D('six_min_walk', 'Six-minute walk distance', 'm', 'point', 'mobility'),
  EnvironmentalAudioExposure: D('audio_env', 'Environmental sound level', 'dB', 'avg', 'other'),
  HeadphoneAudioExposure: D('audio_headphone', 'Headphone sound level', 'dB', 'avg', 'other'),
};

export const BY_KEY: Record<string, MetricDef> = Object.fromEntries(Object.values(QUANTITY).map((m) => [m.key, m]));
BY_KEY.mindful_min = D('mindful_min', 'Mindful minutes', 'min', 'sum', 'other');

/** Names other apps use (Health Auto Export, Shortcuts) mapped to our keys. */
export const ALIASES: Record<string, string> = {
  step_count: 'steps', steps: 'steps', walking_running_distance: 'walk_run_distance', distance_walking_running: 'walk_run_distance', cycling_distance: 'cycling_distance',
  active_energy: 'active_energy', active_energy_burned: 'active_energy', basal_energy_burned: 'basal_energy', resting_energy: 'basal_energy', apple_exercise_time: 'exercise_min', exercise_time: 'exercise_min',
  apple_stand_time: 'stand_min', flights_climbed: 'flights', time_in_daylight: 'daylight_min', heart_rate: 'heart_rate', resting_heart_rate: 'resting_hr', walking_heart_rate_average: 'walking_hr',
  heart_rate_variability: 'hrv', heart_rate_variability_sdnn: 'hrv', hrv: 'hrv', cardio_recovery: 'hr_recovery', vo2_max: 'vo2max', vo2max: 'vo2max',
  weight_body_mass: 'weight', body_mass: 'weight', weight: 'weight', body_mass_index: 'bmi', bmi: 'bmi', body_fat_percentage: 'body_fat', lean_body_mass: 'lean_mass', height: 'height', waist_circumference: 'waist',
  blood_pressure_systolic: 'bp_systolic', blood_pressure_diastolic: 'bp_diastolic', oxygen_saturation: 'spo2', blood_oxygen_saturation: 'spo2', respiratory_rate: 'resp_rate',
  body_temperature: 'body_temp', apple_sleeping_wrist_temperature: 'wrist_temp', blood_glucose: 'glucose', walking_speed: 'walking_speed', walking_step_length: 'step_length',
  walking_asymmetry_percentage: 'walking_asymmetry', apple_walking_steadiness: 'walking_steadiness', six_minute_walking_test_distance: 'six_min_walk', environmental_audio_exposure: 'audio_env', headphone_audio_exposure: 'audio_headphone',
  mindful_minutes: 'mindful_min',
};

/** Convert a reading to the unit this Hub stores. Returns null for a unit we do not understand (the reading is skipped, not guessed). */
export function normalize(def: MetricDef, value: number, unit: string): number | null {
  const u = unit.trim();
  let v = value;
  if (def.fraction && (u === '%' || u === '') ) v = value <= 1 ? value * 100 : value;
  switch (def.unit) {
    case 'm': {
      if (u === 'm' || u === '') return v;
      if (u === 'km') return v * 1000;
      if (u === 'mi') return v * 1609.344;
      if (u === 'ft') return v * 0.3048;
      if (u === 'cm') return v / 100;
      if (u === 'in') return v * 0.0254;
      if (u === 'yd') return v * 0.9144;
      return null;
    }
    case 'kg': {
      if (u === 'kg' || u === '') return v;
      if (u === 'lb' || u === 'lbs') return v * 0.45359237;
      if (u === 'g') return v / 1000;
      if (u === 'st') return v * 6.35029318;
      return null;
    }
    case 'kcal': {
      if (['kcal', 'Cal', 'cal', 'kilocalories'].includes(u) || u === '') return v;
      if (u === 'kJ') return v / 4.184;
      return null;
    }
    case 'degC': {
      if (u === 'degC' || u === '°C' || u === 'C' || u === '') return v;
      if (u === 'degF' || u === '°F' || u === 'F') return ((v - 32) * 5) / 9;
      return null;
    }
    case 'mg/dL': {
      if (u === 'mg/dL' || u === 'mg/dl' || u === '') return v;
      if (/^mmol/.test(u)) return v * 18.0156;
      return null;
    }
    case 'min': {
      if (u === 'min' || u === '') return v;
      if (u === 'hr' || u === 'h') return v * 60;
      if (u === 's' || u === 'sec') return v / 60;
      return null;
    }
    case 'm/s': {
      if (u === 'm/s' || u === '') return v;
      if (u === 'km/hr' || u === 'km/h') return v / 3.6;
      if (u === 'mi/hr' || u === 'mph') return v * 0.44704;
      return null;
    }
    case 'bpm': return ['count/min', 'bpm', ''].includes(u) ? v : null;
    case 'breaths/min': return ['count/min', 'breaths/min', ''].includes(u) ? v : null;
    case 'ms': return u === 'ms' || u === '' ? v : u === 's' ? v * 1000 : null;
    default: {
      // count, %, mmHg, dB, mL/min·kg: stored as given, but only when the unit is the one we expect
      const clean = (x: string): string => x.toLowerCase().replace(/[^a-z0-9%/]/g, '');
      if (u === '' || clean(u) === clean(def.unit) || (def.unit === 'dB' && u.startsWith('dB')) || (def.unit === 'count' && ['count', 'steps', 'flights'].includes(u))) return v;
      return null;
    }
  }
}

/** "HKWorkoutActivityTypeFunctionalStrengthTraining" -> "Functional Strength Training". */
export function activityName(raw: string): string {
  return raw.replace(/^HKWorkoutActivityType/, '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').trim() || 'Workout';
}

export type SleepStage = 'in_bed' | 'asleep' | 'core' | 'deep' | 'rem' | 'awake';
export function sleepStage(raw: string): SleepStage | null {
  const v = raw.replace('HKCategoryValueSleepAnalysis', '');
  switch (v) {
    case 'InBed': return 'in_bed';
    case 'Asleep': case 'AsleepUnspecified': return 'asleep';
    case 'AsleepCore': return 'core';
    case 'AsleepDeep': return 'deep';
    case 'AsleepREM': return 'rem';
    case 'Awake': return 'awake';
    default: return null;
  }
}
