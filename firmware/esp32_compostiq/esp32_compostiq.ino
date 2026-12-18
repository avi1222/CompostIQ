/*
 * CompostIQ Virtual Twin — Production-Ready ESP32-S3 Edge Firmware
 * Blueprint: CIQ-BP-003 Rev 4 | Quasar 5.0 PS02
 *
 * Key Hardware Architecture (Corrected):
 * - DS18B20 Waterproof Probes: Shared digital 1-Wire bus on GPIO15 (4.7k pull-up to 3.3V),
 *   addressed by 64-bit ROM address downloaded from /api/devices/:id/config (NOT analog mux!).
 * - CD74HC4067 16-Channel Analog Mux: Reads 7 capacitive moisture sensors (C0..C6 -> Slots 1..7)
 *   via ADC1 pin GPIO1 (ADC1 avoids ESP32-S3 Wi-Fi/ADC2 conflicts).
 * - ACS712 Current Sensor: ADC1 pin GPIO2 (overcurrent >4.5A -> 2s auto-reverse + halt).
 * - HX711 + Load Cell: GPIO16 (DOUT), GPIO17 (SCK).
 * - Magnetic Reed Door Switch: GPIO18 (INPUT_PULLUP; HIGH = Door Open).
 * - Hardware E-Stop Switch: GPIO8 (INPUT_PULLUP; LOW = Emergency Stop Engaged).
 * - Captive Portal Trigger Button: GPIO9 (Hold LOW 3s at boot -> Wi-Fi AP "CompostIQ-Setup").
 */

#include <Arduino.h>
#include <WiFi.h>
#include <HTTPClient.h>
#include <WebServer.h>
#include <DNSServer.h>
#include <Preferences.h>
#include <LittleFS.h>
#include <ArduinoJson.h>
#include <OneWire.h>
#include <DallasTemperature.h>
#include "HX711.h"
#include <esp_task_wdt.h>

// ---- Pin Map (Safe ESP32-S3 GPIOs; avoids strapping 0/3/45/46, octal flash 26-37, and ADC2) ----
constexpr int PIN_MUX_SIG_ADC  = 1;   // ADC1_CH0 (Capacitive Moisture Mux SIG)
constexpr int PIN_ACS712_ADC   = 2;   // ADC1_CH1 (Motor Current Sensor)
constexpr int PIN_MUX_S0       = 4;
constexpr int PIN_MUX_S1       = 5;
constexpr int PIN_MUX_S2       = 6;
constexpr int PIN_MUX_S3       = 7;
constexpr int PIN_ESTOP_BTN    = 8;   // Active LOW Emergency Stop
constexpr int PIN_PORTAL_BTN   = 9;   // Hold LOW 3s at boot for Captive Portal
constexpr int PIN_DS18B20_BUS  = 15;  // Shared 1-Wire bus (4.7k pull-up to 3.3V)
constexpr int PIN_HX711_DOUT   = 16;
constexpr int PIN_HX711_SCK    = 17;
constexpr int PIN_DOOR_REED    = 18;  // HIGH = Open, LOW = Latched Closed
constexpr int PIN_STATUS_LED   = 21;  // Status LED
constexpr int PIN_RELAY_STIR   = 38;
constexpr int PIN_RELAY_REV    = 39;
constexpr int PIN_RELAY_WATER  = 40;
constexpr int PIN_RELAY_LEAF   = 41;
constexpr int PIN_RELAY_NEEM   = 42;

constexpr char OFFLINE_QUEUE_PATH[] = "/offline_queue.jsonl";
constexpr char FIRMWARE_VERSION[]   = "2.0.0-s3";
constexpr int  WDT_TIMEOUT_SEC      = 30;

// ---- NVS Provisioned Config ----
Preferences prefs;
String cfgSsid;
String cfgPass;
String cfgServerUrl;  // e.g. http://192.168.1.50:3001
String cfgUnitId;     // e.g. CIQ-UNIT-01
String cfgDeviceKey;  // Provisioned once in /iot UI

// ---- Remote Tunable Config (downloaded from GET /api/devices/:id/config) ----
float hx711ScaleFactor      = 2280.0f;
long  hx711TareOffset       = 0;
int   moistureDryAdc        = 3100;
int   moistureWetAdc        = 1350;
unsigned long postIntervalMs    = 30000;
unsigned long cmdPollIntervalMs = 5000;
unsigned long hbIntervalMs      = 30000;

float motorOvercurrentAmps  = 4.5f;
int   stirMaxSec            = 120;
int   waterMaxSec           = 30;
int   dryLeafMaxSec         = 15;
int   neemMaxSec            = 10;
bool  serverEmergencyStop   = false;

uint8_t slotMuxChannel[8] = {0, 0, 1, 2, 3, 4, 5, 6}; // Index 1..7
String  slotDs18b20Hex[8];                            // Index 1..7 ROM hex

// ---- Peripherals & Portal ----
OneWire oneWire(PIN_DS18B20_BUS);
DallasTemperature ds18b20(&oneWire);
HX711 scale;
WebServer portalServer(80);
DNSServer dnsServer;
bool portalMode = false;

unsigned long lastPostMs    = 0;
unsigned long lastCmdPollMs = 0;
unsigned long lastHbMs      = 0;
unsigned long lastCfgMs     = 0;
unsigned long lastLedMs     = 0;
bool ledState               = false;

enum LedPattern { LED_ONLINE, LED_PORTAL, LED_OFFLINE_BUF, LED_FAULT };
LedPattern currentLedPattern = LED_ONLINE;

// ---- Helpers ----
void allRelaysOff() {
  digitalWrite(PIN_RELAY_STIR, LOW);
  digitalWrite(PIN_RELAY_REV, LOW);
  digitalWrite(PIN_RELAY_WATER, LOW);
  digitalWrite(PIN_RELAY_LEAF, LOW);
  digitalWrite(PIN_RELAY_NEEM, LOW);
}

bool isDoorOpen() {
  return digitalRead(PIN_DOOR_REED) == HIGH;
}

bool isHardwareEstop() {
  return digitalRead(PIN_ESTOP_BTN) == LOW || serverEmergencyStop;
}

void selectMuxChannel(uint8_t ch) {
  digitalWrite(PIN_MUX_S0, ch & 0x01);
  digitalWrite(PIN_MUX_S1, (ch >> 1) & 0x01);
  digitalWrite(PIN_MUX_S2, (ch >> 2) & 0x01);
  digitalWrite(PIN_MUX_S3, (ch >> 3) & 0x01);
  delay(15);
}

float readMoisturePct(uint8_t slotNum) {
  selectMuxChannel(slotMuxChannel[slotNum]);
  long sum = 0;
  for (int i = 0; i < 4; i++) {
    sum += analogRead(PIN_MUX_SIG_ADC);
    delay(3);
  }
  int raw = static_cast<int>(sum / 4);
  if (moistureDryAdc == moistureWetAdc) return 50.0f;
  float pct = 100.0f * static_cast<float>(moistureDryAdc - raw) / static_cast<float>(moistureDryAdc - moistureWetAdc);
  return constrain(pct, 0.0f, 100.0f);
}

float readMotorCurrentAmps() {
  long sum = 0;
  for (int i = 0; i < 8; i++) {
    sum += analogRead(PIN_ACS712_ADC);
  }
  float raw = static_cast<float>(sum) / 8.0f;
  float voltage = (raw / 4095.0f) * 3.3f;
  return fabsf((voltage - 1.65f) / 0.10f);
}

bool parseHexAddress(const String& hex, DeviceAddress addr) {
  if (hex.length() != 16) return false;
  for (int i = 0; i < 8; i++) {
    String byteStr = hex.substring(i * 2, i * 2 + 2);
    addr[i] = static_cast<uint8_t>(strtoul(byteStr.c_str(), nullptr, 16));
  }
  return true;
}

float readSlotTempC(uint8_t slotNum) {
  DeviceAddress addr;
  float t = DEVICE_DISCONNECTED_C;
  if (slotDs18b20Hex[slotNum].length() == 16 && parseHexAddress(slotDs18b20Hex[slotNum], addr)) {
    t = ds18b20.getTempC(addr);
  } else {
    t = ds18b20.getTempCByIndex(slotNum - 1);
  }
  if (t <= -126.0f || t > 120.0f) return -127.0f;
  return t;
}

void updateStatusLed() {
  unsigned long now = millis();
  if (currentLedPattern == LED_ONLINE) {
    digitalWrite(PIN_STATUS_LED, HIGH);
    return;
  }
  unsigned long interval = (currentLedPattern == LED_PORTAL) ? 700 : (currentLedPattern == LED_OFFLINE_BUF ? 180 : 100);
  if (now - lastLedMs >= interval) {
    lastLedMs = now;
    ledState = !ledState;
    digitalWrite(PIN_STATUS_LED, ledState ? HIGH : LOW);
  }
}

void enforceEdgeSafety() {
  if (isHardwareEstop() || isDoorOpen()) {
    allRelaysOff();
    currentLedPattern = LED_FAULT;
    return;
  }
  float amps = readMotorCurrentAmps();
  if (amps > motorOvercurrentAmps) {
    digitalWrite(PIN_RELAY_STIR, LOW);
    delay(200);
    digitalWrite(PIN_RELAY_REV, HIGH);
    delay(2000);
    digitalWrite(PIN_RELAY_REV, LOW);
    currentLedPattern = LED_FAULT;
    Serial.println("[SAFETY] ACS712 overcurrent -> auto-reversed 2s and halted!");
  }
}

// ---- Captive Portal Wi-Fi Provisioning ----
void startCaptivePortal() {
  portalMode = true;
  currentLedPattern = LED_PORTAL;
  WiFi.mode(WIFI_AP);
  WiFi.softAP("CompostIQ-Setup");
  IPAddress apIp = WiFi.softAPIP();
  dnsServer.start(53, "*", apIp);

  portalServer.on("/", HTTP_GET, []() {
    String html = "<!DOCTYPE html><html><head><meta name='viewport' content='width=device-width,initial-scale=1'>"
                  "<title>CompostIQ ESP32-S3 Setup</title>"
                  "<style>body{font-family:sans-serif;background:#EFEBDD;color:#1F3D2F;padding:20px;max-width:420px;margin:auto;}"
                  "input{width:100%;padding:8px;margin:6px 0 12px;border:1px solid #8FA68C;border-radius:6px;}"
                  "button{background:#1F3D2F;color:#EFEBDD;padding:10px 16px;border:none;border-radius:8px;width:100%;font-weight:bold;}</style></head><body>"
                  "<h2>CompostIQ ESP32-S3 Provisioning</h2>"
                  "<form method='POST' action='/save'>"
                  "<label>Wi-Fi SSID</label><input name='ssid' value='" + cfgSsid + "' required>"
                  "<label>Wi-Fi Password</label><input name='pass' type='password' value='" + cfgPass + "'>"
                  "<label>Server Base URL (e.g. http://192.168.1.50:3001)</label><input name='url' value='" + cfgServerUrl + "' required>"
                  "<label>Unit ID (e.g. CIQ-UNIT-01)</label><input name='unit' value='" + cfgUnitId + "' required>"
                  "<label>Provisioned X-Device-Key</label><input name='key' value='" + cfgDeviceKey + "' required>"
                  "<button type='submit'>Save & Reboot</button></form></body></html>";
    portalServer.send(200, "text/html", html);
  });

  portalServer.on("/save", HTTP_POST, []() {
    prefs.begin("compostiq", false);
    prefs.putString("ssid", portalServer.arg("ssid"));
    prefs.putString("pass", portalServer.arg("pass"));
    prefs.putString("url", portalServer.arg("url"));
    prefs.putString("unit", portalServer.arg("unit"));
    prefs.putString("key", portalServer.arg("key"));
    prefs.end();
    portalServer.send(200, "text/html", "<h3>Saved! Rebooting CompostIQ node...</h3>");
    delay(1200);
    ESP.restart();
  });

  portalServer.onNotFound([]() {
    portalServer.sendHeader("Location", "/", true);
    portalServer.send(302, "text/plain", "");
  });
  portalServer.begin();
  Serial.println("[PORTAL] Connect to Wi-Fi 'CompostIQ-Setup' -> http://192.168.4.1");
}

// ---- LittleFS Offline Buffer ----
void appendOfflineReading(const String& jsonLine) {
  File f = LittleFS.open(OFFLINE_QUEUE_PATH, FILE_APPEND);
  if (f) {
    f.println(jsonLine);
    f.close();
    currentLedPattern = LED_OFFLINE_BUF;
  }
}

void flushOfflineBuffer() {
  if (WiFi.status() != WL_CONNECTED || !LittleFS.exists(OFFLINE_QUEUE_PATH)) return;
  File f = LittleFS.open(OFFLINE_QUEUE_PATH, FILE_READ);
  if (!f || f.size() == 0) {
    if (f) f.close();
    return;
  }

  String batch = "{\"readings\":[";
  int count = 0;
  while (f.available() && count < 40) {
    String line = f.readStringUntil('\n');
    line.trim();
    if (line.length() > 2) {
      if (count > 0) batch += ",";
      batch += line;
      count++;
    }
  }
  f.close();
  if (count == 0) {
    LittleFS.remove(OFFLINE_QUEUE_PATH);
    return;
  }
  batch += "]}";

  HTTPClient http;
  http.begin(cfgServerUrl + "/api/readings");
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Device-Key", cfgDeviceKey);
  int code = http.POST(batch);
  http.end();
  if (code >= 200 && code < 300) {
    LittleFS.remove(OFFLINE_QUEUE_PATH);
    Serial.printf("[SYNC] Replayed %d buffered readings.\n", count);
  }
}

// ---- Remote Config, Heartbeat & Command Polling ----
void fetchRemoteConfig() {
  if (WiFi.status() != WL_CONNECTED) return;
  HTTPClient http;
  http.begin(cfgServerUrl + "/api/devices/" + cfgUnitId + "/config");
  http.addHeader("X-Device-Key", cfgDeviceKey);
  int code = http.GET();
  if (code == 200) {
    JsonDocument doc;
    if (deserializeJson(doc, http.getString()) == DeserializationError::Ok) {
      serverEmergencyStop = doc["emergencyStop"] | false;
      hx711ScaleFactor = doc["calibration"]["hx711ScaleFactor"] | hx711ScaleFactor;
      hx711TareOffset  = doc["calibration"]["hx711TareOffset"]  | hx711TareOffset;
      moistureDryAdc   = doc["calibration"]["moistureDryAdc"]   | moistureDryAdc;
      moistureWetAdc   = doc["calibration"]["moistureWetAdc"]   | moistureWetAdc;
      postIntervalMs   = (doc["schedules"]["postIntervalSec"] | 30) * 1000UL;
      cmdPollIntervalMs= (doc["schedules"]["commandPollSec"] | 5) * 1000UL;
      hbIntervalMs     = (doc["schedules"]["heartbeatSec"] | 30) * 1000UL;
      stirMaxSec       = doc["safetyLimits"]["stirMaxSec"] | stirMaxSec;
      waterMaxSec      = doc["safetyLimits"]["waterMaxSec"] | waterMaxSec;
      dryLeafMaxSec    = doc["safetyLimits"]["dryLeafMaxSec"] | dryLeafMaxSec;
      neemMaxSec       = doc["safetyLimits"]["neemMaxSec"] | neemMaxSec;
      motorOvercurrentAmps = doc["safetyLimits"]["motorOvercurrentAmps"] | motorOvercurrentAmps;

      for (int s = 1; s <= 7; s++) {
        String key = String(s);
        if (!doc["slotMap"][key].isNull()) slotMuxChannel[s] = doc["slotMap"][key].as<uint8_t>();
        if (!doc["ds18b20Addresses"][key].isNull()) slotDs18b20Hex[s] = doc["ds18b20Addresses"][key].as<String>();
      }
      scale.set_scale(hx711ScaleFactor);
    }
  }
  http.end();
}

void sendHeartbeat() {
  if (WiFi.status() != WL_CONNECTED) return;
  JsonDocument doc;
  doc["firmwareVersion"] = FIRMWARE_VERSION;
  doc["wifiRssi"]        = WiFi.RSSI();
  doc["freeHeap"]        = static_cast<int>(ESP.getFreeHeap());
  doc["uptimeSec"]       = millis() / 1000UL;
  doc["doorOpen"]        = isDoorOpen();

  String body;
  serializeJson(doc, body);
  HTTPClient http;
  http.begin(cfgServerUrl + "/api/devices/" + cfgUnitId + "/heartbeat");
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Device-Key", cfgDeviceKey);
  int code = http.POST(body);
  if (code == 200) {
    JsonDocument resp;
    if (deserializeJson(resp, http.getString()) == DeserializationError::Ok) {
      serverEmergencyStop = resp["emergencyStop"] | false;
    }
  }
  http.end();
}

void ackCommand(const String& cmdId, const String& status, const String& errMsg = "") {
  HTTPClient http;
  http.begin(cfgServerUrl + "/api/devices/" + cfgUnitId + "/commands/" + cmdId + "/ack");
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Device-Key", cfgDeviceKey);
  JsonDocument doc;
  doc["status"] = status;
  if (errMsg.length() > 0) doc["error"] = errMsg;
  String body;
  serializeJson(doc, body);
  http.POST(body);
  http.end();
}

void pollAndExecuteCommands() {
  if (WiFi.status() != WL_CONNECTED) return;
  HTTPClient http;
  http.begin(cfgServerUrl + "/api/devices/" + cfgUnitId + "/commands");
  http.addHeader("X-Device-Key", cfgDeviceKey);
  int code = http.GET();
  if (code != 200) {
    http.end();
    return;
  }

  JsonDocument doc;
  DeserializationError err = deserializeJson(doc, http.getString());
  http.end();
  if (err) return;

  JsonArray cmds = doc["commands"].as<JsonArray>();
  for (JsonObject cmd : cmds) {
    String cmdId = cmd["id"].as<String>();
    String type  = cmd["commandType"].as<String>();
    int durSec   = cmd["payload"]["durationSec"] | 10;

    ackCommand(cmdId, "acked");

    if (isHardwareEstop() || isDoorOpen()) {
      allRelaysOff();
      ackCommand(cmdId, "failed", isHardwareEstop() ? "Local Emergency Stop active" : "Door reed open");
      continue;
    }

    int pin = -1;
    int maxAllowed = 10;
    if (type == "STIR") { pin = PIN_RELAY_STIR; maxAllowed = stirMaxSec; }
    else if (type == "WATER_SPRAY") { pin = PIN_RELAY_WATER; maxAllowed = waterMaxSec; }
    else if (type == "DRY_LEAF_DOSE") { pin = PIN_RELAY_LEAF; maxAllowed = dryLeafMaxSec; }
    else if (type == "NEEM_MIST") { pin = PIN_RELAY_NEEM; maxAllowed = neemMaxSec; }

    if (pin < 0) {
      ackCommand(cmdId, "failed", "Unsupported commandType");
      continue;
    }

    int clampedSec = min(durSec, maxAllowed);
    digitalWrite(pin, HIGH);
    unsigned long startMs = millis();
    bool aborted = false;
    String abortReason;

    while (millis() - startMs < static_cast<unsigned long>(clampedSec) * 1000UL) {
      esp_task_wdt_reset();
      if (isHardwareEstop() || isDoorOpen()) {
        aborted = true;
        abortReason = "Safety interlock tripped mid-run";
        break;
      }
      if (type == "STIR" && readMotorCurrentAmps() > motorOvercurrentAmps) {
        digitalWrite(PIN_RELAY_STIR, LOW);
        delay(200);
        digitalWrite(PIN_RELAY_REV, HIGH);
        delay(2000);
        digitalWrite(PIN_RELAY_REV, LOW);
        aborted = true;
        abortReason = "ACS712 motor overcurrent -> auto-reversed";
        break;
      }
      delay(50);
    }
    allRelaysOff();

    if (aborted) ackCommand(cmdId, "failed", abortReason);
    else ackCommand(cmdId, "executed");
  }
}

void setup() {
  Serial.begin(115200);
  LittleFS.begin(true);

  pinMode(PIN_MUX_S0, OUTPUT);
  pinMode(PIN_MUX_S1, OUTPUT);
  pinMode(PIN_MUX_S2, OUTPUT);
  pinMode(PIN_MUX_S3, OUTPUT);
  pinMode(PIN_DOOR_REED, INPUT_PULLUP);
  pinMode(PIN_ESTOP_BTN, INPUT_PULLUP);
  pinMode(PIN_PORTAL_BTN, INPUT_PULLUP);
  pinMode(PIN_STATUS_LED, OUTPUT);
  pinMode(PIN_RELAY_STIR, OUTPUT);
  pinMode(PIN_RELAY_REV, OUTPUT);
  pinMode(PIN_RELAY_WATER, OUTPUT);
  pinMode(PIN_RELAY_LEAF, OUTPUT);
  pinMode(PIN_RELAY_NEEM, OUTPUT);
  allRelaysOff();

  analogReadResolution(12);
  ds18b20.begin();
  scale.begin(PIN_HX711_DOUT, PIN_HX711_SCK);
  scale.set_scale(hx711ScaleFactor);
  scale.tare();

  prefs.begin("compostiq", true);
  cfgSsid      = prefs.getString("ssid", "");
  cfgPass      = prefs.getString("pass", "");
  cfgServerUrl = prefs.getString("url", "http://192.168.1.50:3001");
  cfgUnitId    = prefs.getString("unit", "CIQ-UNIT-01");
  cfgDeviceKey = prefs.getString("key", "");
  prefs.end();

  bool forcePortal = (digitalRead(PIN_PORTAL_BTN) == LOW);
  if (forcePortal || cfgSsid.length() == 0 || cfgDeviceKey.length() == 0) {
    startCaptivePortal();
    return;
  }

  WiFi.mode(WIFI_STA);
  WiFi.begin(cfgSsid.c_str(), cfgPass.c_str());
  unsigned long startAttempt = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - startAttempt < 12000) {
    delay(250);
  }

  esp_task_wdt_init(WDT_TIMEOUT_SEC, true);
  esp_task_wdt_add(nullptr);

  if (WiFi.status() == WL_CONNECTED) {
    fetchRemoteConfig();
    sendHeartbeat();
  }
}

void loop() {
  updateStatusLed();
  if (portalMode) {
    dnsServer.processNextRequest();
    portalServer.handleClient();
    return;
  }

  esp_task_wdt_reset();
  enforceEdgeSafety();

  unsigned long now = millis();

  if (now - lastCfgMs >= 300000UL) {
    lastCfgMs = now;
    fetchRemoteConfig();
  }

  if (now - lastHbMs >= hbIntervalMs) {
    lastHbMs = now;
    sendHeartbeat();
    flushOfflineBuffer();
  }

  if (now - lastCmdPollMs >= cmdPollIntervalMs) {
    lastCmdPollMs = now;
    pollAndExecuteCommands();
  }

  if (now - lastPostMs >= postIntervalMs) {
    lastPostMs = now;
    ds18b20.requestTemperatures();
    bool doorOpen = isDoorOpen();
    float weightKg = scale.is_ready() ? max(0.0f, scale.get_units(3)) : 0.0f;
    float currentA = readMotorCurrentAmps();

    JsonDocument batchDoc;
    JsonArray arr = batchDoc["readings"].to<JsonArray>();

    for (uint8_t slot = 1; slot <= 7; slot++) {
      JsonObject obj = arr.add<JsonObject>();
      obj["slot_number"]     = slot;
      obj["temperature_c"]   = readSlotTempC(slot);
      obj["moisture_pct"]    = readMoisturePct(slot);
      obj["weight_kg"]       = weightKg;
      obj["motor_current_a"] = currentA;
      obj["door_open"]       = doorOpen;
    }

    String batchBody;
    serializeJson(batchDoc, batchBody);

    if (WiFi.status() == WL_CONNECTED) {
      HTTPClient http;
      http.begin(cfgServerUrl + "/api/readings");
      http.addHeader("Content-Type", "application/json");
      http.addHeader("X-Device-Key", cfgDeviceKey);
      int code = http.POST(batchBody);
      http.end();
      if (code >= 200 && code < 300) {
        currentLedPattern = isHardwareEstop() || doorOpen ? LED_FAULT : LED_ONLINE;
      } else {
        for (JsonObject obj : arr) {
          String line;
          serializeJson(obj, line);
          appendOfflineReading(line);
        }
      }
    } else {
      for (JsonObject obj : arr) {
        String line;
        serializeJson(obj, line);
        appendOfflineReading(line);
      }
    }
  }
}
