/*
 * SPDX-FileCopyrightText: 2026 Dirk Wahrheit
 * SPDX-License-Identifier: Apache-2.0
 *
 * The bus bridge: a second CAN bus joined to the NMEA 2000 bus, a filter per
 * direction, as a Maretron NBE100 does. espOS's espos_n2k::Bridge does the
 * forwarding; this file reads the "bridge" settings, keeps the filters in
 * step with them while the device runs, and reports the counters.
 */
#include "bridge_mode.h"

#include <atomic>
#include <cinttypes>
#include <cstdio>
#include <cstring>
#include <initializer_list>
#include <memory>
#include <new>

#include "esp_http_server.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "espos_cfg_keys.h"
#include "espos_config.h"
#include "espos_httpd.h"
#include "espos_n2k/bridge.h"
#include "espos_n2k/bridge_filter.h"
#include "espos_n2k/pgn_seen.h"
#include "pins.h"

namespace nmea_gw {
namespace {

const char* TAG = "nmea_bridge";

using espos_n2k::Bridge;
using espos_n2k::BridgeDirection;
using espos_n2k::BridgeFilter;

constexpr uint8_t kBusB = 1;

/* Set by bridge_start(), read on the web server's and the config writer's
 * tasks. */
std::atomic<Bridge*> s_bridge{nullptr};
std::atomic<const espos_n2k::TwaiReceiver*> s_rx_b{nullptr};

struct DirectionKeys {
  BridgeDirection dir;
  const char* name;
  const char* mode;
  const char* pgns;
  const char* sources;
};

constexpr DirectionKeys kDirections[] = {
    {BridgeDirection::kAtoB, "a_to_b", ESPOS_CFG_BRIDGE_A_TO_B_MODE, ESPOS_CFG_BRIDGE_A_TO_B_PGNS,
     ESPOS_CFG_BRIDGE_A_TO_B_SOURCES},
    {BridgeDirection::kBtoA, "b_to_a", ESPOS_CFG_BRIDGE_B_TO_A_MODE, ESPOS_CFG_BRIDGE_B_TO_A_PGNS,
     ESPOS_CFG_BRIDGE_B_TO_A_SOURCES},
};

/* The filter one direction's settings describe. A setting that does not
 * parse (a PGN out of range, a PDU1 PGN with a destination byte, more entries
 * than fit) closes the direction to everything but network management rather
 * than guessing: an allow list read as "pass all" would flood the other bus,
 * and the log says which setting to fix. */
BridgeFilter filter_from_config(const DirectionKeys& d) {
  BridgeFilter f;
  char text[520];
  bool ok = espos_config_get_str(ESPOS_CFG_NS_BRIDGE, d.mode, text, sizeof text, nullptr) ==
                ESP_OK &&
            espos_n2k::parse_filter_mode(text, &f.mode);
  if (ok) {
    ok = espos_config_get_str(ESPOS_CFG_NS_BRIDGE, d.pgns, text, sizeof text, nullptr) ==
             ESP_OK &&
         f.parse_pgns(text);
    if (!ok) ESP_LOGE(TAG, "bridge.%s: not a list of PGNs: \"%s\"", d.pgns, text);
  }
  if (ok) {
    ok = espos_config_get_str(ESPOS_CFG_NS_BRIDGE, d.sources, text, sizeof text, nullptr) ==
             ESP_OK &&
         f.parse_sources(text);
    if (!ok) ESP_LOGE(TAG, "bridge.%s: not a list of addresses: \"%s\"", d.sources, text);
  }
  if (!ok) {
    f.clear();
    f.mode = espos_n2k::FilterMode::kAllowList;
    ESP_LOGW(TAG, "%s: only network management crosses until the setting is fixed", d.name);
    return f;
  }
  ESP_LOGI(TAG, "%s: %s, %u PGNs, %u sources", d.name, espos_n2k::filter_mode_name(f.mode),
           (unsigned)f.pgn_count(), (unsigned)f.source_count());
  return f;
}

/* Filters apply as soon as they are saved; only the pins and the bitrate
 * need a restart. Runs on the task that wrote the setting. */
void on_config_change(const char* ns, const char* key, void*) {
  Bridge* bridge = s_bridge.load();
  if (!bridge || strcmp(ns, ESPOS_CFG_NS_BRIDGE) != 0) return;
  for (const DirectionKeys& d : kDirections) {
    if (strcmp(key, d.mode) == 0 || strcmp(key, d.pgns) == 0 || strcmp(key, d.sources) == 0) {
      bridge->set_filter(d.dir, filter_from_config(d));
    }
  }
}

int print_direction(char* out, size_t size, const Bridge& bridge, const DirectionKeys& d) {
  const BridgeFilter f = bridge.filter(d.dir);
  const espos_n2k::BridgeCounters c = bridge.counters(d.dir);
  return snprintf(out, size,
                  "\"%s\":{\"mode\":\"%s\",\"pgns\":%u,\"sources\":%u,\"forwarded\":%" PRIu32
                  ",\"filtered\":%" PRIu32 ",\"dropped\":%" PRIu32 "}",
                  d.name, espos_n2k::filter_mode_name(f.mode), (unsigned)f.pgn_count(),
                  (unsigned)f.source_count(), c.forwarded, c.filtered, c.dropped);
}

/* GET /api/v1/bridge. "dropped" rising means the far bus cannot take frames
 * as fast as the near one delivers them: a busy bus, or a far side that is
 * not acknowledging (unplugged, or bus off -- see "bus_b"). */
esp_err_t get_bridge(httpd_req_t* req) {
  char json[512];
  const espos_n2k::TwaiReceiver* rx_b = s_rx_b.load();
  if (!rx_b) {
    /* Turned on, but it never got as far as the second bus: the log says
     * why (pins, bitrate, a chip with one controller). */
    return espos_httpd_send_json(req, "200 OK", "{\"running\":false,\"bus_b\":null}");
  }
  Bridge* bridge = s_bridge.load();
  int n = snprintf(json, sizeof json,
                   "{\"running\":%s,\"bus_b\":{\"running\":%s,\"frames\":%" PRIu32
                   ",\"errors\":%" PRIu32 ",\"bus_off\":%" PRIu32 "}",
                   bridge && bridge->running() ? "true" : "false",
                   rx_b->bus_running() ? "true" : "false", rx_b->frames_received(),
                   rx_b->error_count(), rx_b->bus_off_count());
  if (!bridge) {
    n = n < 0 ? n : n + snprintf(json + n, sizeof json - n, "}");
    if (n < 0 || n >= (int)sizeof json) {
      return espos_httpd_send_error(req, "500 Internal Server Error", "overflow",
                                    "status does not fit");
    }
    return espos_httpd_send_json(req, "200 OK", json);
  }
  for (const DirectionKeys& d : kDirections) {
    if (n < 0 || n >= (int)sizeof json - 1) break;
    json[n++] = ',';
    n += print_direction(json + n, sizeof json - n, *bridge, d);
  }
  if (n < 0 || n >= (int)sizeof json - 1) {
    return espos_httpd_send_error(req, "500 Internal Server Error", "overflow",
                                  "status does not fit");
  }
  json[n++] = '}';
  json[n] = '\0';
  return espos_httpd_send_json(req, "200 OK", json);
}

/* GET /api/v1/bridge/pgns: what has arrived on each side since boot, for
 * the filter page. Rows are [pgn, frames, filtered, last source, age ms],
 * compact because a busy bus fills all 96 rows on both sides. Names are not
 * here: the page carries canboat's, and the firmware decodes nothing. Sent in
 * chunks so the httpd task never holds the whole document. */
esp_err_t get_bridge_pgns(httpd_req_t* req) {
  Bridge* bridge = s_bridge.load();
  if (!bridge) {
    return espos_httpd_send_json(req, "200 OK", "{\"a_to_b\":null,\"b_to_a\":null}");
  }
  constexpr size_t kMax = espos_n2k::PgnSeenTable::kMaxPgns;
  std::unique_ptr<espos_n2k::SeenPgn[]> rows(new (std::nothrow) espos_n2k::SeenPgn[kMax]);
  if (!rows) {
    return espos_httpd_send_error(req, "503 Service Unavailable", "no_memory",
                                  "no memory for the table");
  }
  httpd_resp_set_type(req, "application/json");
  httpd_resp_set_hdr(req, "Cache-Control", "no-store");
  const int64_t now = esp_timer_get_time();
  char line[96];
  bool first_dir = true;
  for (const DirectionKeys& d : kDirections) {
    uint32_t overflow = 0;
    const size_t n = bridge->seen(d.dir, rows.get(), kMax, &overflow);
    snprintf(line, sizeof line, "%s\"%s\":{\"overflow\":%" PRIu32 ",\"pgns\":[",
             first_dir ? "{" : "]},", d.name, overflow);
    first_dir = false;
    if (httpd_resp_sendstr_chunk(req, line) != ESP_OK) return ESP_FAIL;
    for (size_t i = 0; i < n; ++i) {
      const espos_n2k::SeenPgn& r = rows[i];
      const int64_t age_ms = now > r.last_us ? (now - r.last_us) / 1000 : 0;
      snprintf(line, sizeof line,
               "%s[%" PRIu32 ",%" PRIu32 ",%" PRIu32 ",%u,%" PRId64 "]", i ? "," : "", r.pgn,
               r.frames, r.filtered, (unsigned)r.last_source, age_ms);
      if (httpd_resp_sendstr_chunk(req, line) != ESP_OK) return ESP_FAIL;
    }
  }
  if (httpd_resp_sendstr_chunk(req, "]}}") != ESP_OK) return ESP_FAIL;
  return httpd_resp_sendstr_chunk(req, nullptr);
}

}  // namespace

bool bridge_enabled() {
  bool enabled = false;
  espos_config_get_bool(ESPOS_CFG_NS_BRIDGE, ESPOS_CFG_BRIDGE_ENABLED, &enabled);
  return enabled;
}

void bridge_start(espos_n2k::TwaiReceiver* rx_a, espos_n2k::TwaiTransmitter* tx_a,
                  gpio_num_t a_tx_pin, gpio_num_t a_rx_pin) {
  /* Registered before anything can fail, so a bridge that is on but not
   * running says so instead of answering 404. */
  static const httpd_uri_t uri = {
      .uri = "/api/v1/bridge",
      .method = HTTP_GET,
      .handler = get_bridge,
      .user_ctx = nullptr,
  };
  static const httpd_uri_t pgns_uri = {
      .uri = "/api/v1/bridge/pgns",
      .method = HTTP_GET,
      .handler = get_bridge_pgns,
      .user_ctx = nullptr,
  };
  for (const httpd_uri_t* u : {&uri, &pgns_uri}) {
    if (espos_httpd_register(u) != ESP_OK) ESP_LOGW(TAG, "GET %s not registered", u->uri);
  }

  if (espos_n2k::kMaxBuses < 2) {
    ESP_LOGE(TAG, "this chip has one CAN controller; a bridge needs two (C5, C6, P4)");
    return;
  }
  if (!rx_a->bus_running()) {
    ESP_LOGE(TAG, "the NMEA 2000 bus is not running, so there is nothing to bridge");
    return;
  }

  gpio_num_t tx_pin = pin_from_config(ESPOS_CFG_NS_BRIDGE, ESPOS_CFG_BRIDGE_TX_PIN, -1, true);
  gpio_num_t rx_pin = pin_from_config(ESPOS_CFG_NS_BRIDGE, ESPOS_CFG_BRIDGE_RX_PIN, -1, false);
  if (tx_pin == GPIO_NUM_NC || rx_pin == GPIO_NUM_NC) return;
  if (tx_pin == rx_pin || tx_pin == a_tx_pin || tx_pin == a_rx_pin || rx_pin == a_tx_pin ||
      rx_pin == a_rx_pin) {
    ESP_LOGE(TAG, "second bus TX %d / RX %d: each bus needs two pins of its own", (int)tx_pin,
             (int)rx_pin);
    return;
  }

  int32_t kbit = 250;
  espos_config_get_i32(ESPOS_CFG_NS_BRIDGE, ESPOS_CFG_BRIDGE_BITRATE_KBIT, &kbit);
  if (kbit != 125 && kbit != 250 && kbit != 500 && kbit != 1000) {
    ESP_LOGE(TAG, "bridge.bitrate_kbit: %" PRId32 " is not 125, 250, 500 or 1000", kbit);
    return;
  }

  /* static: the bridge keeps pointers to all four, and the device runs until
   * it reboots. Constructed only once the checks above have passed, because a
   * receiver for a bus the chip does not have is not a thing to build. */
  static espos_n2k::TwaiReceiver rx_b({
      .tx_pin = tx_pin,
      .rx_pin = rx_pin,
      .bitrate = static_cast<uint32_t>(kbit) * 1000,
      .bus = kBusB,
  });
  static espos_n2k::TwaiTransmitter tx_b(espos_n2k::TwaiTransmitterConfig{.bus = kBusB});
  rx_b.start();
  tx_b.start();
  s_rx_b = &rx_b;
  if (!rx_b.bus_running() || !tx_b.running()) {
    ESP_LOGE(TAG, "second bus did not start on TX %d / RX %d", (int)tx_pin, (int)rx_pin);
    return;
  }

  /* Started only now, so a bridge that cannot run leaves a receive-only
   * gateway receive only. Stopped again if the bridge fails, for the same
   * reason; the server holds no pointer to it then. */
  const bool started_tx_a = !tx_a->running();
  if (started_tx_a) tx_a->start();

  /* Published and subscribed before the filters are first read, so a save
   * that lands in between is applied again rather than lost. */
  static Bridge bridge(rx_a, tx_a, &rx_b, &tx_b);
  s_bridge = &bridge;
  const bool subscribed = espos_config_subscribe(on_config_change, nullptr) == ESP_OK;
  if (!subscribed) {
    ESP_LOGW(TAG, "filter changes take effect after a restart");
  }
  for (const DirectionKeys& d : kDirections) {
    bridge.set_filter(d.dir, filter_from_config(d));
  }
  const esp_err_t err = bridge.start();
  if (err != ESP_OK) {
    ESP_LOGE(TAG, "bridge did not start: %s", esp_err_to_name(err));
    if (subscribed) espos_config_unsubscribe(on_config_change, nullptr);
    s_bridge = nullptr;
    if (started_tx_a) tx_a->stop();
    return;
  }
  ESP_LOGI(TAG, "bridging to a second bus on TX=%d RX=%d at %" PRId32 " kbit/s", (int)tx_pin,
           (int)rx_pin, kbit);
}

}  // namespace nmea_gw
