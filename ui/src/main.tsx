// SPDX-FileCopyrightText: 2026 Dirk Wahrheit
// SPDX-License-Identifier: Apache-2.0
//
// espOS's web UI plus the gateway's own page. The bridge endpoint is
// registered only when the bridge is switched on, so the tab appears only
// then.
import { endpointExists, mount, registerPage } from "../../espos/ui/src/mount";
import { BridgePage } from "./bridge";

registerPage({ path: "/bridge", title: "Bridge", page: BridgePage, order: 45, available: () => endpointExists("/bridge") });
mount();
