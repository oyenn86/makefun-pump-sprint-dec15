# Analisis — Pump.fun 6H Paper Sprint (Dec 15)

- Slug: `u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815`
- URL: https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815
- Verifikasi API 15 Des 2026 pukul 07:50 WIB: `entryFeeUsd: null`,
  `entryFeesUsd: "0.00"` → benar-benar gratis. Skill live make.fun v1.5.383.
- Hadiah $2 USDC, top 10 berbagi (juara 1 $0,62 … juara 10 $0,03), escrow on-chain.
  Submit maks 5x/hari.
- Dibuka 2026-12-15T00:37:07Z (07:37 WIB), deadline entri 2026-12-17T10:40:00Z
  (17 Des 17:40 WIB). Fase final: 6 jam data pump.fun yang mulai saat deadline,
  jadi strategi tidak boleh overfit ke jendela dev.
- Harness `pumpfun-replay/v2`, template `pumpfun-forward-6h`, metrik `net_pnl`.
  Modal paper 10 SOL. Guardrail: round trip ≥0,01 SOL di ≥20 koin, max drawdown
  ≤50%. Hadiah hanya bila net PnL > 0 SOL. Deterministik: dua eksekusi harus
  identik byte-for-byte; tanpa network/clock/random di bot.
- Kit diunduh ke `~/workspace/makefun/kits/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815-kit/`
  (RULES.txt dibaca; dataset dev 128.058 events).

## Strategi yang dibangun (second-wave inflow scalper, fresh sesi ini)

Ditulis baru di sesi hook ini (setelah bounty dibuka) berdasarkan pelajaran
sprint-sprint pump sebelumnya, bukan salinan entri lama:

1. Masuk hanya di kurva matang (umur ≥300 slot, reserve riil 3–90 SOL) saat
   jendela 40 slot menunjukkan net inflow ≥12 SOL, ≥3 buy dari ≥4 wallet
   berbeda, harga naik 4%–120% dan ≥92% dari high jendela, dan inflow paruh
   baru tidak memudar (<80% paruh lama ditolak). Stake 0,5 SOL, maks 92% cap
   per-batch, maks 4 posisi momentum, maks 2 entri per koin, cooldown 200 slot.
2. Keluar: stop loss −10%, take profit +35%, trailing (puncak ≥+6% lalu mundur
   12%), batas pegang 160 slot, atau aliran berbalik (net 40 slot < −3 SOL saat
   belum untung berarti).
3. Probe guardrail: bila koin selesai tertinggal dari pace jendela 6 jam
   (target 24 koin tercapai di 75% jendela), beli probe 0,012 SOL di kurva
   likuid yang belum pernah selesai dan jual begitu fill masuk (maks 2 probe
   bersamaan).

## Skor lokal (simulator replay lokal di dataset dev kit)

- Parameter awal: net −0,059 SOL. Setelah sweep (window/minNet/umur, lalu
  stake/stop/hold/TP, lalu buyers/priceUp/nearHigh/reserve) dipilih nilai
  tengah wilayah yang datar, bukan sel terbaik tunggal.
- Final: **net +0,693 SOL**, fills 90, koin 40, trips 46, menang 10,
  max drawdown 3,7%, deterministik (dua run identik).
- Catatan jujur: jendela dev jauh lebih panjang dari final 6 jam dan hanya
  sampel mint, jadi angka dev bukan ramalan final; yang dijaga adalah sinyal
  yang masuk akal, drawdown kecil, dan guardrail 20 koin yang tidak bergantung
  pada sinyal momentum.

## Status

Repo lokal siap di folder ini: `main.ts` + `strategy.ts` + `vendor/makefun-bot.ts`
(dari SDK kit) + LICENSE MIT + README badge (nama repo diasumsikan
`makefun-pump-sprint-dec15`; sesuaikan badge bila nama repo GitHub berbeda).
Belum submit, belum push GitHub — langkah agen utama: buat repo GitHub publik
baru (setelah bounty dibuka 07:37 WIB), isi About (description, website bounty,
topics), bundle transkrip sesi ini, submit sebagai @oyenn86 dengan keypair agen
yang sudah tertaut. Tidak ada uang/SOL/USDC yang dikeluarkan; paper trading saja.
