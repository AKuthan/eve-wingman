# EVE Wingman

EVE Online ESI için lokal MCP sunucusu (TypeScript, resmi MCP SDK, stdio). Claude'un canlı veri çekmesini sağlar.

> EVE Wingman gayriresmî bir topluluk aracıdır; CCP Games ile bir bağlantısı yoktur. EVE Online ve ilgili tüm markalar CCP hf.'ye aittir.

| Araç | Ne yapar | Giriş gerekir mi |
|---|---|---|
| `jita_prices(names[])` | Jita IV - Moon 4 (60003760) istasyonundaki en düşük sell / en yüksek buy, The Forge (10000002) emirlerinden | Hayır |
| `market_history(names[], days?, include_daily?)` | The Forge bölgesinin günlük market geçmişinden özet (son gün ortalaması, dönem ortalaması, en düşük / en yüksek, günlük ortalama hacim ve emir sayısı, yüzde değişim). Veri bölge geneli, yalnızca Jita 4-4 değil. `days` 1–365, varsayılan 30; günlük satırlar `include_daily` ile | Hayır |
| `pi_colonies(character?, with_value?)` | Koloniler: sistem, gezegen, tip, extractor ürünü + bitiş zamanı, fabrikaların ürettiği şey, launchpad / storage / command center içeriği (`storage`). `with_value` ile depodakiler Jita sell / buy fiyatıyla değerlenir, koloni ve karakter toplamları döner. Karakter verilmezse hepsi | Evet |
| `pi_expiring(within_hours?, character?)` | Süresi dolmuş veya `within_hours` (varsayılan 24) içinde dolacak extractor'lar tek listede, bitişe göre sıralı; extractor'ı çalışmayan koloniler `idle_colonies` altında | Evet |
| `character_skills(character, filter?)` | Skill adı ve seviyesi, isteğe bağlı ada göre süzme | Evet |
| `skill_queue(character?)` | Eğitilen skill + hedef seviye + bitiş, kuyruğun bitişi, kuyruktaki skill sayısı, `paused` / `empty` | Evet |
| `wallet(character?)` | Karakter başına ISK bakiyesi ve toplam | Evet |
| `market_orders(character?)` | Açık alış / satış emirleri: öğe, fiyat, kalan / toplam miktar, konum, bitiş tarihi. Jita 4-4'teki emirler için `best_price` ve `outbid` | Evet |
| `assets(character?, search?)` | `search` ile: adı eşleşen kalemler konuma göre gruplu (konteyner / gemi içindekiler bulundukları istasyona / yapıya bağlanır). `search` olmadan: konum başına özet. En fazla 200 satır, kesilirse `truncated` | Evet |
| `industry_jobs(character?)` | Aktif sanayi işleri: aktivite, ürün, run, bitiş, kalan saat, durum; teslim almaya hazır olanlar `ready` | Evet |

Zaman alanları (`expiry_time`, `finish_date`, `queue_finish_date`, `end_date`, `issued`, `expires`, `last_update`) UTC kalır; her birinin yanında aynı anı yerel saatle veren `_local` ikizi döner (ör. `"2026-11-24T01:30:00+03:00"`). Kullanılan dilim çıktının üst düzeyindeki `timezone` alanında.

Karakter adı büyük/küçük harf duyarsızdır; benzersizse adın bir parçası da yeterli. Çok karakterli araçlarda bir karakterin hatası (ör. eksik scope) diğerlerini etkilemez; o karakter için `error` alanı döner.

## Gereksinimler

- Node.js 18.12+ (Node 18 artık EOL; 20/22 önerilir)
- Bir EVE geliştirici uygulaması (client ID)

## Kurulum

### 1. EVE uygulaması oluştur

<https://developers.eveonline.com/applications> → **Create New Application**

- Connection type: **Authentication & API Access**
- Scopes (hepsi yalnızca okuma):
  - `esi-planets.manage_planets.v1`
  - `esi-skills.read_skills.v1`
  - `esi-skills.read_skillqueue.v1`
  - `esi-wallet.read_character_wallet.v1`
  - `esi-markets.read_character_orders.v1`
  - `esi-assets.read_assets.v1`
  - `esi-industry.read_character_jobs.v1`
  - `esi-universe.read_structures.v1` (oyuncu yapılarının adı için)
- Callback URL: `http://localhost:8642/callback`

Client secret'e ihtiyaç yok; PKCE akışı kullanılıyor. Sadece **Client ID**'yi kopyala.

> **Scope listesi değişti (v2).** Uygulaman eski iki scope ile kayıtlıysa, geliştirici sayfasında yukarıdaki listenin tamamını ekle. Daha önce giriş yapmış her karakter `eve-wingman login` ile **yeniden** giriş yapmalı; eski token'da yeni scope'lar yok ve ilgili araçlar o karakter için "scope eksik" hatası döner. `eve-wingman list` her karakterin scope'larını gösterir.

### 2. Derle ve kaydet

```powershell
npm install
```

```powershell
npm run build
```

```powershell
npm link
```

(`npm link` istemezsen aşağıdaki her `eve-wingman` yerine `node dist/cli.js` kullan.)

```powershell
eve-wingman setup --client-id <CLIENT_ID>
```

Farklı port: `--port 9000` (callback URL'yi de ona göre kaydet).

### 3. Karakterleri bağla

Her karakter için bir kez (4 hesap → 4 kez). Tarayıcı açılır; EVE'ye o hesapla giriş yap ve karakteri seç:

```powershell
eve-wingman login
```

Hesaplar arasında geçiş için tarayıcıda EVE oturumundan çıkış yapman veya gizli pencere kullanman gerekebilir (giriş linki terminale de yazılır).

```powershell
eve-wingman list
```

Bir karakteri kaldırmak: `eve-wingman logout "Karakter Adı"`

### Kurulumu kontrol et: `doctor`

```powershell
eve-wingman doctor
```

Kullanılan config klasörünü (ve neden seçildiğini), varsa diğer config kopyalarını (aynı mı farklı mı), client ID'nin ayarlı olup olmadığını, her karakterin scope'larını, eksik scope'ları ve anahtar zincirinde token'ı olup olmadığını gösterir. Token değeri asla yazdırılmaz; yalnızca var/yok bilgisi verilir.

### Config klasörü (Windows ve Claude Desktop)

Claude Desktop paketli (MSIX) bir uygulama: içinden çalışan süreçlerin `%APPDATA%` yazmaları `%LOCALAPPDATA%\Packages\Claude_…\LocalCache\Roaming\eve-wingman` klasörüne yönlendirilir, normal bir terminal ise gerçek `%APPDATA%\eve-wingman` klasörünü görür. İki ayrı config oluşmasın diye Windows'ta klasör şöyle seçilir (her süreçte aynı fiziksel klasör):

1. `EVE_WINGMAN_CONFIG_DIR` ayarlıysa her zaman o.
2. `%APPDATA%` altında görülen `config.json` bir paket kopyasıyla birebir aynıysa o paket kopyası.
3. `%APPDATA%` altında config yoksa ve tek bir paket kopyası varsa o paket kopyası (terminalden yapılan `login` de Claude'daki sunucunun okuduğu dosyaya yazar).
4. `%APPDATA%` kopyası paket kopyasından **farklıysa** stderr'e iki dosyayı da adlandıran bir uyarı yazılır; tek paket kopyası varsa o kullanılır (Claude'daki sunucunun okuduğu), birden fazlaysa `%APPDATA%`. Kopyaları birleştirip birini silmek veya `EVE_WINGMAN_CONFIG_DIR` ayarlamak gerekir.
5. Config yok ve birden fazla paket kopyası varsa biri sessizce seçilmez: uyarı verilir ve `%APPDATA%` kullanılır.
6. Diğer durumlarda `%APPDATA%\eve-wingman`. macOS ve Linux'ta davranış değişmedi.

## Claude'a bağlama

`<REPO>` yerine bu klasörün tam yolunu yaz.

### Claude Desktop

`claude_desktop_config.json` dosyasına ekle (Windows: `%APPDATA%\Claude\claude_desktop_config.json`, macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`), sonra Claude Desktop'ı yeniden başlat:

```json
{
  "mcpServers": {
    "eve-wingman": {
      "command": "node",
      "args": ["C:\\<REPO>\\dist\\cli.js"]
    }
  }
}
```

### Claude Code

```powershell
claude mcp add eve-wingman --scope user -- node "C:\<REPO>\dist\cli.js"
```

veya proje kökündeki `.mcp.json`:

```json
{
  "mcpServers": {
    "eve-wingman": {
      "command": "node",
      "args": ["C:\\<REPO>\\dist\\cli.js"]
    }
  }
}
```

`claude mcp list` ile bağlı olduğunu kontrol et.

## Extractor uyarısı (Windows)

`eve-wingman notify`, `pi_expiring` ile süresi dolmuş veya 2 saat (`--hours`) içinde dolacak extractor'ları bulur ve hepsi için tek bir Windows bildirimi gösterir (saatler yerel saatle). Her extractor programı yalnızca bir kez bildirilir; extractor yeniden kurulunca (yeni bitiş zamanı) yeni program sayılır. Bir karakter hata verirse (ör. token iptal) bu da bildirilir, en fazla günde bir kez.

Elle deneme (bildirim göstermez, durum yazmaz):

```powershell
eve-wingman notify --dry-run
```

Görev Zamanlayıcı'ya kaydetme (her 30 dakikada bir, yalnızca oturum açıkken; konsol penceresi açılmaz):

```powershell
eve-wingman notify-task install
```

Seçenekler: `--every <dakika>` (varsayılan 30), `--hours <saat>` (varsayılan 2). Durum: `eve-wingman notify-task status`, kaldırma: `eve-wingman notify-task remove`.

Config klasörüne yazılan dosyalar (hiçbiri gizli değil): `notify-state.json` (bildirilen programlar), `notify.log` (görev çalışmalarının özeti), `notify-launcher.vbs` (görevin çalıştırdığı gizli pencere başlatıcı). Bildirim başarısız olursa durum kaydedilmez, sonraki çalışmada tekrar denenir. Claude masaüstü uygulaması paketli (MSIX) bir uygulama: içinden çalışan süreçlerin `%APPDATA%` yazmaları `%LOCALAPPDATA%\Packages\Claude_…\LocalCache\Roaming` altına yönlendirilir, Görev Zamanlayıcı ise bu klasörü görmez. `notify-task install` config'in fiziksel konumunu bulur, başlatıcıyı oraya yazar ve görevde `EVE_WINGMAN_CONFIG_DIR`'i ona ayarlar; kurulum çıktısı kullanılan klasörü gösterir.

Proje klasörü taşınırsa veya yeniden adlandırılırsa `notify-task install` tekrar çalıştırılmalı (başlatıcı `dist/cli.js`'in tam yolunu içerir).

## Güvenlik

- Refresh token'lar **yalnızca işletim sisteminin anahtar zincirinde** tutulur (Windows Credential Manager / macOS Keychain / Linux Secret Service), servis adı `eve-wingman`, hesap `character:<id>`. Repoya veya düz dosyaya yazılmaz.
- Config klasöründe (Windows: `%APPDATA%\eve-wingman`) yalnızca gizli olmayan veriler var: client ID, karakter adı/ID listesi, statik isim cache'i (`name-cache.json`).
- Access token'lar sadece bellekte tutulur, süresi dolmadan 60 sn önce otomatik yenilenir; SSO yeni refresh token verirse anahtar zincirindeki güncellenir.
- Access token'lar SSO'nun JWKS anahtarlarıyla doğrulanır (issuer, audience, client ID).
- Callback sunucusu yalnızca loopback'te (127.0.0.1 / ::1) dinler; `state` ve PKCE `S256` doğrulanır.
- Yalnızca okuma scope'ları istenir (liste yukarıda); yazma yetkisi yok.

## ESI uyumu

Kod, <https://esi.evetech.net/meta/openapi.json> şemasına (OpenAPI 3.1, compatibility date `2020-01-01`) ve <https://developers.eveonline.com/docs/> dokümanlarına göre yazıldı:

- Yollar versiyonsuz (`/markets/{region_id}/orders`, `/characters/{id}/planets` ...), her istekte `X-Compatibility-Date: 2020-01-01`.
- Yanıtlar `Expires` / `Cache-Control` süresince bellekte cache'lenir; süre dolunca `If-None-Match` ile koşullu istek atılır (304 daha az token harcar).
- Eski hata limiti (`X-ESI-Error-Limit-Remain/Reset`, 420) ve yeni kayan pencere limiti (`X-Ratelimit-*`, 429 + `Retry-After`) izlenir; limite yaklaşınca yavaşlar.
- Aynı anda giden aynı istekler birleştirilir, eşzamanlılık 8 ile sınırlı.
- `X-Pages` ile sayfalanan uçlarda tüm sayfalar çekilir, `Last-Modified` tutarlılığı kontrol edilir.
- type_id → isim ve isim → type_id çevirileri cache'lenir (bellek + diskte `name-cache.json`).
- User-Agent: `eve-wingman/0.1.0`. CCP iletişim bilgisi önerir; eklemek istersen `EVE_WINGMAN_USER_AGENT_CONTACT` ortam değişkenini ayarla.

- Oyuncu yapılarının adı `/universe/structures/{id}` ile çözülür. Önce veriyi isteyen karakterin token'ı, o reddedilirse `esi-universe.read_structures.v1` scope'una sahip diğer giriş yapmış karakterler giriş sırasıyla denenir; ilk başarılı sonuç herkes için cache'lenir. Ret (401/403/404) karakter+yapı çifti bazında cache'lenir; aynı çift için tekrar istek atılıp hata limiti harcanmaz. Hiçbir karakter erişemiyorsa `Structure #<id>` döner. Sistem adı eklenmez: `/characters/{id}/orders`, `/industry/jobs` ve `/assets` yanıtlarında yapının sistemini veren bir alan yok (orders'ta yalnızca `region_id` var).

Not: PLEX artık global PLEX pazarında işlem görüyor, Jita'da emri yok; araç böyle durumlarda `note` alanıyla açıklama döner. PI verisi ESI'de yalnızca koloni oyun içinde görüntülendiğinde güncellenir (`last_update`).

## Testler

Sahte ESI yanıtlarıyla çalışan fixture testleri (ağ, giriş veya anahtar zinciri gerekmez) ve canlı ESI'ye karşı smoke testler:

```powershell
npm run test:verbose
```

Fixture testleri (`time`, `config`, `pi`, `market`, `character`, `notify`) ve girişsiz canlı testler (Jita istasyon ID'si, fiyatlar, market geçmişi, cache, MCP stdio uçtan uca) her zaman çalışır. Giriş gerektiren canlı testler (skills, skill queue, wallet, orders, assets, industry) giriş yapmış **her** karakterde, karakter başına ayrı bir alt test olarak sırayla çalışır; alt testin adı karakter adıdır. İlgili scope'u olmayan karakter nedeni yazılarak atlanır, bir karakterin hatası diğerlerini durdurmaz. Hiç karakter yoksa bu testler atlanır.

Özet çıktı (alt testler görünmez):

```powershell
npm test
```

## Ortam değişkenleri

| Değişken | Anlamı |
|---|---|
| `EVE_CLIENT_ID` | Config'teki client ID'yi geçersiz kılar |
| `EVE_CALLBACK_PORT` | Callback portu (varsayılan 8642) |
| `EVE_WINGMAN_CONFIG_DIR` | Config klasörü (her zaman öncelikli; bkz. "Config klasörü") |
| `EVE_WINGMAN_USER_AGENT_CONTACT` | User-Agent'a eklenecek iletişim bilgisi |
| `EVE_WINGMAN_TIMEZONE` | `_local` alanlarının saat dilimi, IANA adıyla (varsayılan `Europe/Istanbul`; ör. `UTC`, `Europe/Berlin`). Geçersizse varsayılan kullanılır ve stderr'e uyarı yazılır |

## Başka bir bilgisayara kurulum

Token'lar yalnızca login yapılan bilgisayarın anahtar zincirinde durur; depoyla taşınmaz. Yeni bilgisayarda:

```powershell
git clone <DEPO_URL> eve-wingman
```

```powershell
cd eve-wingman
```

```powershell
npm install
```

```powershell
npm run build
```

```powershell
node dist/cli.js setup --client-id <CLIENT_ID>
```

Sonra her karakter için bir kez `node dist/cli.js login` (hesaplar arasında tarayıcıda EVE oturumundan çıkış yap) ve
"Claude'a bağlama" bölümündeki ayarı o bilgisayardaki klasör yoluyla ekle. Client ID aynı kalır; EVE uygulamasını yeniden
oluşturmak gerekmez.
