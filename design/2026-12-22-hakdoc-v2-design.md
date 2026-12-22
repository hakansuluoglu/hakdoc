# HakDoc v2 — tasarım

Tarih: 2026-12-22 · Dal: `v2` · Durum: uygulanıyor

## Amaç

Markdown notlarını tek bir yerde (evdeki Raspberry Pi) tutan, Mac / iOS / web'den
aynı arayüzle açılan, Obsidian vault biçimiyle ve Obsidian topluluk eklentileriyle
uyumlu, kendi agent'ı olan bir not uygulaması.

v1'in sorunları ve v2'deki karşılığı:

| v1 sorunu | v2 kararı |
|---|---|
| İmzasız `.dmg`, kurulumu zor | Kurulum yok: HTTPS üzerinden PWA. Mac'te "Dock'a ekle", iOS'ta "Ana Ekrana Ekle". |
| Tek makinede çalışıyor | Sunucu Pi'de, erişim Tailscale üzerinden her cihazdan. |
| Arayüz zayıf | Arayüz sıfırdan; Obsidian temalarının hedeflediği sınıf ve CSS değişkeni iskeletiyle. |
| Eklenti yok | Obsidian eklenti API'si (`obsidian` modülü) tarayıcıda yeniden uygulanıyor. |
| Sadece AI özet | Vault üzerinde araç kullanan yerleşik agent paneli. |

## Kararlar

1. **Repo kalır, ön yüz sıfırdan yazılır.** Eklentiler `App / Vault / Workspace /
   MetadataCache` nesne modelini, global DOM yardımcılarını (`createEl` vb.) ve
   uygulamanın sağladığı CodeMirror 6'yı bekliyor. v1'in ön yüzünde bunların
   hiçbiri yok; üstüne eklemek yeniden yazmaktan pahalı. `ai/` sağlayıcı katmanı
   taşınır, Tauri kaldırılır (git geçmişinde duruyor).
2. **Tauri yerine PWA.** İmza ve kurulum derdi tamamen kalkıyor; tek kod tabanı
   üç platformu karşılıyor.
3. **"Eklenti uyumlu" tanımı:** `manifest.json` içinde `isDesktopOnly: false` olan
   (yani Obsidian mobilde de çalışan) eklentiler hedeftir. Bunlar yalnızca
   `obsidian` modülüne ve tarayıcı API'lerine ihtiyaç duyar. Node/Electron
   isteyen masaüstü eklentileri kapsam dışıdır; yüklenmeye çalışılırsa açık bir
   "masaüstü gerektirir" mesajı gösterilir.
4. **Kabul kümesi** (her biri başsız tarayıcıda yüklenip hatasız `onload` vermeli):
   Voice (vault'ta kurulu olan), Dataview, Templater, Calendar, Tasks, Kanban,
   Style Settings, Copilot (agent eklentisi) ve Minimal teması. Liste
   değiştirilebilir.
5. **Disk biçimi Obsidian ile aynı.** Ayarlar `.obsidian/` altında aynı dosya
   adlarıyla durur; aynı klasör gerçek Obsidian ile de açılabilir.
6. **Temiz uygulama.** Obsidian'ın paketlenmiş kodu, CSS'i ve ikonları repoya
   girmez; adı marka olarak kullanılmaz. Uyumluluğun gerektirdiği arayüz
   tanımlayıcıları (`obsidian` modül adı, `.obsidian` klasörü, tema sınıf adları)
   bunun dışındadır. rea ile gözlenen şey davranış ve arayüz sözleşmesidir (yükleyici
   sözleşmesi, global'ler, sınıf adları, CSS değişken adları, dosya biçimleri);
   bunlar kendi kodumuzla yeniden uygulanır. Ham kanıt `.research/` altında,
   git dışında kalır.
7. **Erişim yalnızca tailnet'ten.** Sunucu Pi'de `127.0.0.1`'e bağlanır,
   `tailscale serve` HTTPS sonlandırır. İnternete açık bir uç yok.
8. **Pi'ye kurulum yalnızca eklemelidir.** Kendi compose projesi (`hakdoc`), kendi
   portu; mevcut `hakai` yığınına, nginx'e ve Cloudflare tüneline dokunulmaz.

## Mimari

```
tarayıcı / PWA (Mac, iOS, web)
  ├─ obsidian modülü (API yüzeyi)      web/src/obsidian/
  ├─ uygulama kabuğu ve görünümler     web/src/app/
  ├─ CodeMirror 6 editör               web/src/editor/
  ├─ Markdown işleyici                 web/src/markdown/
  └─ eklenti yükleyici                 web/src/plugins/
        │  HTTPS + WebSocket (tailscale serve)
        ▼
sunucu (Node, Pi'de Docker)            server/
  ├─ vault dosya API'si + değişiklik bildirimi (WebSocket)
  ├─ arama
  ├─ eklenti / tema kurulumu (topluluk kayıt defterinden)
  ├─ requestUrl vekili (eklentilerin CORS'suz HTTP istekleri)
  └─ agent (vault araçlarıyla model döngüsü)   server/agent/, ai/
        ▼
vault klasörü (Pi diskinde düz .md dosyaları + .obsidian/)
```

### Birimler

- **`server/`** — Vault'a erişimin tek kapısı. Yol doğrulaması (vault dışına
  çıkış yok), atomik yazma, `chokidar` ile izleme, WebSocket ile istemcilere
  olay yayını.
- **`web/src/obsidian/`** — Eklentilerin `require('obsidian')` ile aldığı modül:
  `Plugin, Component, Events, App, Vault, TFile, TFolder, Workspace,
  WorkspaceLeaf, ItemView, MarkdownView, Editor, MetadataCache, FileManager,
  Modal, SuggestModal, FuzzySuggestModal, Notice, Menu, Setting,
  PluginSettingTab, MarkdownRenderer, requestUrl, Platform, moment, setIcon…`
  Yüzey, kabul kümesindeki eklentilerin gerçekten çağırdığı üyelerden başlayarak
  doldurulur.
- **`web/src/plugins/`** — `main.js`'i CommonJS olarak çalıştırır; `obsidian`,
  `@codemirror/*`, `@lezer/*` modüllerini uygulamanın kendi kopyalarından verir;
  `data.json` okur/yazar, `styles.css` enjekte eder, etkinleştirme yaşam döngüsü.
- **`web/src/app/`** — Çalışma alanı (bölmeler, sekmeler, kenar çubukları),
  dosya gezgini, arama, hızlı geçiş, komut paleti, ayarlar, geri bağlantılar,
  anahat, etiketler, günlük not, şablonlar, yer imleri.
- **`web/src/editor/`** — Kaynak modu, canlı önizleme, okuma modu.
- **`web/src/markdown/`** — Obsidian lehçesi: wikilink, gömme, callout, blok
  referansı, etiket, özellikler (frontmatter), yorum, vurgu, dipnot, matematik,
  mermaid, görev listesi.
- **`server/agent/`** — Vault araçları (oku, ara, yaz, taşı) ile model döngüsü;
  istemcide sohbet paneli. Yazma işlemleri kullanıcıya gösterilir.

## Hata durumları

- Sunucuya ulaşılamıyor: uygulama kabuğu servis işçisinden açılır, açık notlar
  salt okunur kalır, bağlantı gelince yeniden senkronlanır.
- Aynı dosya iki cihazda düzenlenmiş: yazma isteği son bilinen `mtime` ile gider;
  uyuşmazlıkta sunucu reddeder, istemci birleştirme/üstüne yazma sorar.
- Eklenti `onload` sırasında hata verirse yalnızca o eklenti devre dışı kalır,
  hata ayarlar ekranında görünür.

## Doğrulama

- Sunucu ve çekirdek modeller için birim testleri (vitest).
- Uyumluluk koşusu: başsız Chromium'da uygulama açılır, kabul kümesindeki her
  eklenti kurulur, hatasız `onload` ve eklentiye özgü bir duman testi beklenir.
- Pi üzerinde uçtan uca: HTTPS adresinden açılış, not oluşturma, başka
  istemciye canlı yansıma.
- Gerçek iPhone üzerinde test bu oturumdan yapılamaz; mobil yerleşim tarayıcı
  öykünmesiyle doğrulanır.

## Kapsam dışı (bu sürüm)

Canvas düzenleme, Bases, Sync/Publish karşılıkları, masaüstü-yalnız eklentiler,
App Store / imzalı yerel uygulama.
