# Building a bus bridge

A design for a bus bridge from an ESP32-C5 dev kit and two SN65HVD230
transceiver boards. It has not been built on hardware yet; the pins follow
Espressif's C5 pinout and the transceiver board's schematic. The firmware
side is in the README, under "Bridging a second bus".

![Wiring](bridge-wiring.svg)

## Parts

* **An ESP32-C5 dev kit with 16 MB of flash**, such as Waveshare's
  ESP32-C5-WIFI6-KIT-N16R4: the C5 release image uses the 16 MB partition
  table, so a kit with 8 MB (Espressif's ESP32-C5-DevKitC-1-N8R8, say) needs
  a build of its own. An ESP32-C6 (4 MB is enough) or -P4 works the same
  way; any other ESP32 has only one CAN controller.
* **Two SN65HVD230 transceiver boards.** Seengreat's
  [CAN HAT](https://seengreat.com/wiki/81/can-hat) is one: a bare
  SN65HVD230 with CANTX, CANRX, 3V3 and GND on one header and a jumper for its
  120 Ω terminator. Boards with an MCP2515 on them do not work: that is a CAN
  controller of its own, on SPI, and its transceiver pins are not on the
  header.
* **Termination.** Two 120 Ω resistors per bus on a bench.
* **On the boat**, a 12 V to 5 V converter for the kit, and drop cables.

## Connections

| ESP32-C5 | Board A | Board B |
|---|---|---|
| GPIO 4 | CANTX (D) | |
| GPIO 5 | CANRX (R) | |
| GPIO 23 | | CANTX (D) |
| GPIO 24 | | CANRX (R) |
| 3V3 | 3V3 | 3V3 |
| GND | GND | GND |

GPIO 4 and 5 are the firmware's defaults for bus A. Bus B has no default: set
TX 23 and RX 24 on the **Bus bridge** settings page, turn on **Bridge a
second bus**, and restart. Any other free GPIO works too, but keep both buses
off the C5's strapping pins (GPIO 2, 3, 7, 25, 26, 27, 28), the USB pins (13,
14) and GPIO 15, which the PSRAM uses on kits that have it. These are the
GPIO numbers of the chip; where they sit on the header differs between kits,
so check your kit's pinout.

Power the SN65HVD230 boards from 3V3, never 5 V: their RX output drives the
C5's pin directly, and the C5 takes 3.3 V at most.

## Termination

Each bus is a line with 120 Ω at both ends, and the bridge stands at one end
of each:

* **On a bench**, close the 120 Ω jumper on both boards and put a second
  120 Ω across CAN H and CAN L at the far end of each bus.
* **On a boat**, the bridge sits at the end of each segment's backbone, so
  its boards' jumpers are that end's terminators, and the far ends keep
  theirs. If a board hangs off a backbone by a drop cable instead, open its
  jumper: a drop cable adds no terminator.

## Power and separation

On a bench the kit runs from USB-C. On a boat, power it from bus A: a 12 V to
5 V converter from NET-S (red) and NET-C (black) into the kit's 5V pin. Bus B
needs its own NET-S supply for its devices; the bridge does not pass power
across.

The two segments share the kit's ground, so this build joins them
electrically. The Maretron NBE100 it stands in for isolates them. For that,
use an isolated transceiver on bus B, such as an ADM3053 (VCC from the kit's
5V pin, VIO from 3V3) or an ISO1042 with an isolated DC/DC converter. Its
logic side's ground goes to the kit's GND; its bus side's ground goes to bus
B's NET-C and nowhere else, so the two segments share no conductor.
