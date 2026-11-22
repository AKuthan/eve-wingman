# eve-mcp v2 geliştirme planı

Sıra: Faz 1 → Faz 2 → Faz 3. Her fazın sonunda `npm run test:verbose` yeşil olmalı.

## Genel kurallar

- Endpoint yolu, parametre ve yanıt alanlarını hafızadan yazma. Önce
  `https://esi.evetech.net/meta/openapi.json` şemasını indir ve ilgili yolu oradan oku.
  Aşağıdaki endpoint notları şemadan 2026-11-22'de alındı; yine de doğrula.
- Tüm ESI çağrıları mevcut `EsiClient` (`src/esi.ts`) üzerinden gider; cache, limit ve
  sayfalama mantığı orada. Doğrudan `fetch` kullanma.
- id → isim çevirileri `NameResolver` (`src/names.ts`) üzerinden; yeni statik aramalar
  (ör. structure adı) oraya cache'li metod olarak eklenir.
- Node 18.12 uyumu korunur: `typescript@5.9` ve `jose@5` sürümlerini yükseltme.
- MCP modunda stdout protokole ayrılmıştır; log için yalnızca `console.error`.
- `eve-mcp login` komutunu ÇALIŞTIRMA (tarayıcı açar). Auth gerektiren kod, sahte
  `fetchImpl` ile fixture testleriyle doğrulanır.
- Refresh token'lar yalnızca keychain'de kalır; dosyaya token yazan kod ekleme.
- Git commit atma.
- Araç çıktıları mevcut stildedir: `snake_case` alanlı JSON, hata durumunda `isError`.
- `node_modules` taşınmadı: önce `npm install`.

## Faz 1 — PI zenginleştirme (yeni scope yok)

Kaynak: `GET /characters/{character_id}/planets/{planet_id}` yanıtındaki `pins[].contents`
(`type_id`, `amount`) zaten geliyor ama kullanılmıyor.

1. `pi_colonies` çıktısına koloni başına `storage` ekle: extractor ve fabrika OLMAYAN
   pin'lerin (launchpad, storage, command center) `contents` alanları type'a göre
   toplanır → `[{ item, amount }]`, miktara göre azalan.
2. `pi_colonies` için isteğe bağlı `with_value: boolean` parametresi. Verilirse her storage
   satırına `jita_sell` ve `jita_buy` birim fiyatı ile `sell_value` / `buy_value` eklenir;
   koloni ve karakter başına toplamlar da döner.
   - `tools.ts` içindeki fiyat mantığını type_id ile çalışan bir iç fonksiyona ayır
     (`jitaPrices` isim → id çevirip onu çağırsın); PI tarafı isim turu atmadan aynı
     fonksiyonu kullansın. Aynı type için tek istek (cache zaten birleştirir).
3. Yeni araç `pi_expiring(within_hours?: number = 24, character?: string)`:
   tüm karakterlerin extractor'larından süresi dolmuş veya `within_hours` içinde dolacak
   olanları tek düz listede, bitiş zamanına göre artan sırada döner:
   `{ character, system, planet, product, expiry_time, hours_left, expired }`.
   Ayrıca extractor'ı hiç kurulu olmayan / `expiry_time`'ı olmayan koloniler
   `idle_colonies` altında listelenir. Bir karakter hata verirse diğerleri yine döner.
   - Koloni çekme + ayrıştırma kodunu `pi_colonies` ile ortak bir fonksiyona çıkar.

Testler:
- Sahte `fetchImpl` ile fixture testi (`src/test/pi.test.ts`): 2 karakter, birkaç koloni;
  storage toplama, `with_value` toplamları, `pi_expiring` sıralaması ve `within_hours`
  filtresi, bir karakterin 403 vermesi durumu.
- Canlı smoke testlere `pi_expiring` eklenir (karakter yoksa atlanır).

## Faz 2 — Market geçmişi (giriş gerektirmez)

Endpoint: `GET /markets/{region_id}/history?type_id=` (type_id zorunlu, scope yok).
Yanıt satırı: `date, average, highest, lowest, order_count, volume`.

Yeni araç `market_history(names: string[], days?: number = 30, include_daily?: boolean)`:
- Bölge The Forge (10000002). Veri bölge geneli, Jita istasyonuna özel DEĞİL; çıktıda
  bunu belirten bir alan olsun.
- Öğe başına özet: son günün ortalaması, `days` günlük ortalama fiyat, en düşük / en
  yüksek, günlük ortalama hacim, günlük ortalama emir sayısı, dönem başı → sonu yüzde
  değişim, veri olan gün sayısı.
- `include_daily` true ise günlük satırlar da döner; varsayılan kapalı (çıktı kısa kalsın).
- `days` 1–365 arası sınırlanır. Geçmişi olmayan öğe (boş dizi veya 404) hata değil,
  `note` ile döner. Çözülemeyen isimler `unresolved` altında.

Testler: canlı smoke — Tritanium için 30 gün, hacim > 0, fiyat > 0; bilinmeyen isim
`unresolved`'da; ikinci çağrı ağa çıkmıyor.

## Faz 3 — Yeni scope'lar (tek seferde)

Henüz hiçbir karakter login olmadı; bu yüzden scope listesini şimdi genişletmek bedelsiz.

`SCOPES` (`src/config.ts`) şunlarla genişler (hepsi salt okuma):

| Scope | Endpoint |
|---|---|
| `esi-skills.read_skillqueue.v1` | `GET /characters/{id}/skillqueue` |
| `esi-wallet.read_character_wallet.v1` | `GET /characters/{id}/wallet` (yanıt düz sayı) |
| `esi-markets.read_character_orders.v1` | `GET /characters/{id}/orders` |
| `esi-assets.read_assets.v1` | `GET /characters/{id}/assets` (sayfalı, `X-Pages`) |
| `esi-industry.read_character_jobs.v1` | `GET /characters/{id}/industry/jobs` |
| `esi-universe.read_structures.v1` | `GET /universe/structures/{structure_id}` (oyuncu yapılarının adı) |

Ortak altyapı:
- `requireScope(character, scope)`: `CharacterRecord.scopes` içinde yoksa ağa çıkmadan
  "X karakterinde Y scope'u yok, `eve-mcp login` ile yeniden giriş yap" hatası.
- Çok karakterli araçlarda karakter başına hata izole edilir (`pi_colonies`'taki gibi).
- Konum adı çözümü (`NameResolver`): istasyon ve sistem → `POST /universe/names`;
  oyuncu yapısı → `/universe/structures/{id}` (token gerekir; 403 = erişim yok →
  `"Structure #<id>"` döner ve negatif sonuç da cache'lenir ki hata limiti yanmasın).

Araçlar:
1. `skill_queue(character?)` — karakter başına: şu an eğitilen skill + hedef seviye +
   bitiş, kuyruğun toplam bitiş zamanı, kuyruktaki skill sayısı, `paused` / `empty`
   bayrağı. `finish_date`'i geçmiş girdiler elenir; `finish_date` yoksa kuyruk duraklamış.
2. `wallet(character?)` — karakter başına bakiye + toplam.
3. `market_orders(character?)` — açık emirler: öğe adı, alış/satış, fiyat, kalan/toplam
   miktar, konum adı, bitiş tarihi (`issued` + `duration` gün). Jita 4-4'teki emirler
   için mevcut emir defteriyle karşılaştır: `best_price` ve `outbid: boolean`.
   Başka konumlardaki emirlerde karşılaştırma yapılmaz.
4. `assets(character?, search?: string)` — varlıklar binlerce satır olabilir:
   - `search` verilirse: type adı eşleşen kalemler, konuma göre gruplu, miktarlarıyla.
   - verilmezse: konum başına özet (farklı type sayısı, toplam adet).
   - Konteyner/gemi içindeki kalemler (`location_type: item`) üst `item_id` zinciri
     izlenerek kök konuma bağlanır.
   - Çıktı en fazla 200 satır; kesildiyse `truncated: true` ve toplam sayı.
5. `industry_jobs(character?)` — aktif işler: aktivite adı (`activity_id` eşlemesini
   şemadan/dokümandan doğrula), ürün adı, run sayısı, bitiş, kalan saat, durum.
   `status: ready` olanlar ayrıca işaretlenir.

Testler: her araç için sahte `fetchImpl` ile fixture testi (ayrıştırma, scope eksikliği
hatası, karakter izolasyonu, assets üst zincir çözümü ve kesme) + canlı smoke testi
(karakter yoksa ya da scope eksikse atlanır).

## Bitirirken

- `README.md`: araç tablosu, uygulama kaydındaki scope listesi, "scope listesi değişti,
  her karakter yeniden login olmalı" notu.
- `src/cli.ts` yardım metnindeki scope listesi `SCOPES`'tan geldiği için kendiliğinden
  güncellenir; kontrol et.
- `package.json` test betikleri tüm test dosyalarını çalıştırmalı.
- Son rapor: fazlara göre ne eklendi, test sonuçları (geçen / atlanan / kalan), canlı
  doğrulanamayan kısımlar, plandan sapılan yerler ve nedeni.
