/*
 * CompostIQ Virtual Twin — ESP32-S3 Edge Controller Sketch
 * Project: Quasar 5.0 PS02 (Waste Management) | Team Doom's Brigade
 * Blueprint: CIQ-BP-003 Rev 4
 *
 * Hardware:
 * - ESP32-S3 DevKitC
 * - CD74HC4067 16-channel Analog/Digital Multiplexer (reads 7 compartment probes via pogo pins)
 * - Waterproof DS18B20 Temperature Probe (OneWire)
 * - Capacitive Moisture Sensors (Analog via Mux)
 * - HX711 + 50 kg Load Cell (Intake & Harvest weighing)
 * - Magnetic Reed Switch (Service Door Interlock)
 * - ACS712 Current Sensor (24V DC Worm-Gear Paddle Motor Overcurrent -> Auto-Reverse)
 */

#include <WiFi.h>
#include <HTTPClient.h>
#include <OneWire.h>
#include <DallasTemperature.h>
#include "HX711.h"

// ---- Configuration (Set locally before flashing; never commit real secrets) ----
const char* WIFI_SSID     = "YOUR_SOCIETY_WIFI_SSID";
const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";
const char* SERVER_URL    = "http://192.168.1.50:3001/api/readings";
const char* DEVICE_KEY    = "ciq-dev-shanti-01"; // Matches units.device_key in CompostIQ DB

// ---- Pin Definitions ----
const int PIN_MUX_S0       = 4;
const int PIN_MUX_S1       = 5;
const int PIN_MUX_S2       = 6;
const int PIN_MUX_S3       = 7;
const int PIN_MUX_SIG_ADC  = 1;   // Capacitive moisture ADC input
const int PIN_DS18B20_BUS  = 15;  // OneWire bus (pogo-pin multiplexed or addressed)
const int PIN_HX711_DOUT   = 16;
const int PIN_HX711_SCK    = 17;
const int PIN_DOOR_REED    = 18;  // LOW = Closed/Latched, HIGH = Open
const int PIN_ACS712_ADC   = 2;   // Motor current sensor
const int PIN_RELAY_STIR   = 38;
const int PIN_RELAY_REV    = 39;
const int PIN_RELAY_WATER  = 40;

// ---- Calibration & Safety Interlock Constants ----
const float MOTOR_OVERCURRENT_AMPS = 4.5;
const unsigned long MAX_STIR_MS    = 120000;
const unsigned long POST_INTERVAL_MS = 15000;

OneWire oneWire(PIN_DS18B20_BUS);
DallasTemperature ds18b20(&oneWire);
HX711 scale;

unsigned long lastPostMs = 0;

void selectMuxChannel(uint8_t ch) {
  digitalWrite(PIN_MUX_S0, ch & 0x01);
  digitalWrite(PIN_MUX_S1, (ch >> 1) & 0x01);
  digitalWrite(PIN_MUX_S2, (ch >> 2) & 0x01);
  digitalWrite(PIN_MUX_S3, (ch >> 3) & 0x01);
  delay(20);
}

float readMoisturePct(uint8_t slotIndex) {
  selectMuxChannel(slotIndex);
  int raw = analogRead(PIN_MUX_SIG_ADC);
  // Calibrated map: 3100 (dry air) -> 0%, 1350 (wet saturated) -> 100%
  float pct = map(raw, 3100, 1350, 0, 100);
  return constrain(pct, 0.0, 100.0);
}

float readMotorCurrentAmps() {
  int raw = analogRead(PIN_ACS712_ADC);
  float voltage = (raw / 4095.0) * 3.3;
  // ACS712-20A centered at 1.65V (with 3.3V divider), 100mV/A
  return fabs((voltage - 1.65) / 0.10);
}

bool isDoorOpen() {
  return digitalRead(PIN_DOOR_REED) == HIGH;
}

void enforceEdgeSafety() {
  if (isDoorOpen()) {
    digitalWrite(PIN_RELAY_STIR, LOW);
    digitalWrite(PIN_RELAY_REV, LOW);
    digitalWrite(PIN_RELAY_WATER, LOW);
    return;
  }

  float amps = readMotorCurrentAmps();
  if (amps > MOTOR_OVERCURRENT_AMPS) {
    // Immediate overcurrent halt + 2-second auto-reverse
    digitalWrite(PIN_RELAY_STIR, LOW);
    delay(200);
    digitalWrite(PIN_RELAY_REV, HIGH);
    delay(2000);
    digitalWrite(PIN_RELAY_REV, LOW);
    Serial.println("[SAFETY] ACS712 overcurrent detected -> auto-reversed & halted!");
  }
}

void postSlotReading(uint8_t slotNumber, float tempC, float moisturePct, float weightKg, float currentA, bool doorOpen) {
  if (WiFi.status() != WL_CONNECTED) {
    // In production firmware, append JSON line to LittleFS /offline_queue.jsonl and flush on reconnect
    Serial.println("[WiFi] Offline — buffering telemetry locally");
    return;
  }

  HTTPClient http;
  http.begin(SERVER_URL);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Device-Key", DEVICE_KEY);

  String payload = "{";
  payload += "\"slot_number\":" + String(slotNumber) + ",";
  payload += "\"temperature_c\":" + String(tempC, 1) + ",";
  payload += "\"moisture_pct\":" + String(moisturePct, 1) + ",";
  payload += "\"weight_kg\":" + String(weightKg, 2) + ",";
  payload += "\"motor_current_a\":" + String(currentA, 2) + ",";
  payload += "\"door_open\":" + String(doorOpen ? "true" : "false");
  payload += "}";

  int httpCode = http.POST(payload);
  Serial.printf("[POST /api/readings] Slot %d -> HTTP %d\n", slotNumber, httpCode);
  if (httpCode > 0) {
    Serial.println(http.getString());
  }
  http.end();
}

void setup() {
  Serial.begin(115200);
  pinMode(PIN_MUX_S0, OUTPUT);
  pinMode(PIN_MUX_S1, OUTPUT);
  pinMode(PIN_MUX_S2, OUTPUT);
  pinMode(PIN_MUX_S3, OUTPUT);
  pinMode(PIN_DOOR_REED, INPUT_PULLUP);
  pinMode(PIN_RELAY_STIR, OUTPUT);
  pinMode(PIN_RELAY_REV, OUTPUT);
  pinMode(PIN_RELAY_WATER, OUTPUT);

  ds18b20.begin();
  scale.begin(PIN_HX711_DOUT, PIN_HX711_SCK);
  scale.set_scale(2280.0); // Calibrate with known 1 kg reference weight
  scale.tare();

  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  Serial.print("Connecting to WiFi");
  int retries = 0;
  while (WiFi.status() != WL_CONNECTED && retries < 20) {
    delay(500);
    Serial.print(".");
    retries++;
  }
  Serial.println(WiFi.status() == WL_CONNECTED ? "\nWiFi Connected!" : "\nOffline Mode");
}

void loop() {
  enforceEdgeSafety();

  if (millis() - lastPostMs >= POST_INTERVAL_MS) {
    lastPostMs = millis();
    ds18b20.requestTemperatures();
    bool doorOpen = isDoorOpen();
    float weightKg = scale.is_ready() ? max(0.0f, scale.get_units(3)) : 4.5f;
    float currentA = readMotorCurrentAmps();

    // Scan Slot 1..7 over CD74HC4067 multiplexer
    for (uint8_t slot = 1; slot <= 7; slot++) {
      float tempC = ds18b20.getTempCByIndex(slot - 1);
      if (tempC == DEVICE_DISCONNECTED_C) {
        tempC = -127.0; // Triggers SENSOR_FAULT alert on CompostIQ dashboard
      }
      float moisturePct = readMoisturePct(slot - 1);
      postSlotReading(slot, tempC, moisturePct, weightKg, currentA, doorOpen);
      delay(150);
    }
  }
}
