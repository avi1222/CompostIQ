# CompostIQ ESP32-S3 Firmware & Wiring Guide

**Board:** `esp32-s3-devkitc-1` (PlatformIO + Arduino Framework)  
**Blueprint:** `CIQ-BP-003 Rev 4`

---

## Corrected Hardware Design

1. **DS18B20 Temperature Probes (Digital 1-Wire Bus):**  
   All 7 waterproof DS18B20 probes share a **single digital 1-Wire bus** on `GPIO15` with a **4.7 kΩ pull-up resistor to 3.3V** — **NOT** routed through the CD74HC4067 analog multiplexer. Each probe is identified by its 64-bit ROM address, mapped to Slots 1–7 in the web app (`/iot` → Device Config → `GET /api/devices/:id/config`).
2. **CD74HC4067 16-Channel Analog Multiplexer:**  
   Multiplexes the 7 **analog capacitive moisture sensors** (channels `C0`–`C6` → Slots `1`–`7`) into **ADC1** pin `GPIO1`.
3. **ADC1-Only Analog Inputs (Wi-Fi Safe):**  
   On ESP32-S3, **ADC2 pins conflict with Wi-Fi**. Both analog inputs (`GPIO1` for moisture mux SIG and `GPIO2` for ACS712 current) are strictly on **ADC1**.

---

## Pin Map & Wiring Table

| Signal / Peripheral | ESP32-S3 GPIO | Direction / Type | Notes & Safety |
|---|---|---|---|
| Capacitive Moisture Mux `SIG` | `GPIO1` (`ADC1_CH0`) | Analog Input | Connect CD74HC4067 `SIG` here; `VCC` = 3.3V |
| ACS712 Motor Current `OUT` | `GPIO2` (`ADC1_CH1`) | Analog Input | Use 3.3V voltage divider; >4.5A triggers 2s auto-reverse |
| CD74HC4067 `S0 / S1 / S2 / S3` | `GPIO4, GPIO5, GPIO6, GPIO7` | Digital Output | Channel select (`C0..C6` → Slots 1..7) |
| Hardware Emergency Stop | `GPIO8` | `INPUT_PULLUP` | Active LOW NC/NO switch; drops all relays immediately |
| Captive Portal Setup Button | `GPIO9` | `INPUT_PULLUP` | Hold LOW 3s at boot to enter `CompostIQ-Setup` AP |
| DS18B20 1-Wire Bus `DQ` | `GPIO15` | 1-Wire Bidirectional | **Requires 4.7 kΩ pull-up to 3.3V** |
| HX711 Load Cell `DOUT / SCK` | `GPIO16` / `GPIO17` | Digital I/O | 50 kg load cell amplifier |
| Service Door Reed Switch | `GPIO18` | `INPUT_PULLUP` | `LOW` = Latched Closed, `HIGH` = Open (blocks actuators) |
| Status LED | `GPIO21` | Digital Output | Solid = Online, Slow = AP Portal, Fast = Offline Buffer, Rapid = Fault |
| Relay: Paddle Stir Forward | `GPIO38` | Digital Output | Active HIGH opto-isolated relay |
| Relay: Paddle Stir Reverse | `GPIO39` | Digital Output | Active HIGH; 2s auto-reverse on overcurrent |
| Relay: Water Mist Pump | `GPIO40` | Digital Output | Enforces single-shot & daily limits |
| Relay: Dry-Leaf Hopper Auger | `GPIO41` | Digital Output | Triggered when moisture > 65% |
| Relay: Neem Repellent Mist | `GPIO42` | Digital Output | Scheduled odor/insect control |

### Pin Conflict Warnings (Do NOT Use)
- **Strapping Pins (`GPIO0`, `GPIO3`, `GPIO45`, `GPIO46`):** Avoid for relays or active-low buttons to prevent boot-mode glitches.
- **Octal Flash / PSRAM (`GPIO26`–`GPIO37`):** Reserved internally on ESP32-S3-N8R8/N16R8 modules; never connect sensors or relays here.
- **ADC2 Pins (`GPIO11`–`GPIO20` ADC2):** Unavailable when Wi-Fi is active; keep analog inputs on `GPIO1`–`GPIO10` (ADC1).

---

## Building & Flashing (PlatformIO)

```bash
cd firmware
pio run -t upload
pio device monitor -b 115200
```

---

## Wi-Fi Captive Portal & Local Hardware Mode

1. **First Boot (or hold `GPIO9` LOW at boot):** ESP32-S3 starts Wi-Fi AP **`CompostIQ-Setup`**.
2. Connect from your phone, open **`http://192.168.4.1`**, and enter:
   - Wi-Fi SSID & Password
   - Server Base URL: for **Local Hardware Mode** on your laptop, use the LAN URL shown in `/iot` (e.g., `http://192.168.1.50:3001`)
   - Unit ID (e.g., `CIQ-UNIT-01`)
   - Provisioned `X-Device-Key` (generated once in `/iot` → Device Key Provisioning Wizard)
3. The node reboots, downloads calibration/thresholds/DS18B20 ROM addresses from `GET /api/devices/:id/config`, sends `POST /api/devices/:id/heartbeat`, batches readings to `POST /api/readings`, and polls `GET /api/devices/:id/commands` every 5 seconds.
