/*
 * SPDX-FileCopyrightText: 2026 Dirk Wahrheit
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include <cinttypes>

#include "driver/gpio.h"
#include "esp_log.h"
#include "esp_private/esp_gpio_reserve.h"
#include "espos_config.h"

namespace nmea_gw {

/* A pin from the settings, or the build's default for this chip when the
 * setting is -1 (a default of -1 means there is none). GPIO_NUM_NC when the
 * pin cannot be used, which espos_n2k answers by leaving the bus stopped with
 * one log line.
 *
 * Pins the flash or PSRAM already use are refused rather than handed to the
 * TWAI driver: rerouting one of those takes the flash away from the CPU, and a
 * device that crashes at every boot can no longer be reached to put the
 * setting back. */
inline gpio_num_t pin_from_config(const char* ns, const char* key, int build_default,
                                  bool output) {
  static const char* TAG = "nmea_gateway";
  int32_t pin = -1;
  if (espos_config_get_i32(ns, key, &pin) != ESP_OK || pin < 0) {
    pin = build_default;
  }
  if (pin < 0) {
    ESP_LOGE(TAG, "%s.%s is not set", ns, key);
    return GPIO_NUM_NC;
  }
  const bool valid = output ? GPIO_IS_VALID_OUTPUT_GPIO(pin) : GPIO_IS_VALID_GPIO(pin);
  if (!valid) {
    ESP_LOGE(TAG, "%s.%s: GPIO %" PRId32 " cannot be a CAN %s pin on this chip", ns, key, pin,
             output ? "TX" : "RX");
    return GPIO_NUM_NC;
  }
  if (esp_gpio_is_reserved(BIT64(pin))) {
    ESP_LOGE(TAG, "%s.%s: GPIO %" PRId32 " belongs to the flash or PSRAM", ns, key, pin);
    return GPIO_NUM_NC;
  }
  return static_cast<gpio_num_t>(pin);
}

}  // namespace nmea_gw
