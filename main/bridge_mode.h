/*
 * SPDX-FileCopyrightText: 2026 Dirk Wahrheit
 * SPDX-License-Identifier: Apache-2.0
 */
#pragma once

#include "driver/gpio.h"
#include "espos_n2k/twai_receiver.h"
#include "espos_n2k/twai_transmitter.h"

namespace nmea_gw {

/* True when the "bridge" settings ask for a second bus. Read before the first
 * bus's transmitter starts, because the bridge sends on it even when the
 * gateway's own candump clients may not. */
bool bridge_enabled();

/* Brings up the second bus and the bridge to the first, with the filters from
 * the "bridge" settings, and registers GET /api/v1/bridge. a_pins are the
 * first bus's pins, which the second may not reuse. rx_a and tx_a must be
 * started and live for good. Logs and returns on any failure: the first bus
 * and the candump server keep running without the bridge. */
void bridge_start(espos_n2k::TwaiReceiver* rx_a, espos_n2k::TwaiTransmitter* tx_a,
                  gpio_num_t a_tx_pin, gpio_num_t a_rx_pin);

}  // namespace nmea_gw
