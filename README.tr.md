<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/brand/aftershock-banner-dark.svg">
  <img src="images/brand/aftershock-banner.svg" width="100%" alt="AfterShock — interaktif deprem laboratuvarı · Creative Computational Architecture">
</picture>

<a href="LICENSE"><img align="right" src="images/brand/license-mit-mini.svg" width="116" alt="Lisans: MIT"></a>
<img align="right" src="images/brand/cca-mini.svg" width="120" alt="Creative Computational Architecture">

*[🇬🇧 English](README.md) · 🇹🇷 Türkçe*

[![Kod: MIT](https://img.shields.io/badge/Kod-MIT-666666?style=flat-square&labelColor=1A1A1A)](LICENSE) [![Three.js ile](https://img.shields.io/badge/Altyap%C4%B1-Three.js_%2B_vanilla_JS-666666?style=flat-square&labelColor=1A1A1A)](#mimari) [![Deprem yönetmeliği](https://img.shields.io/badge/Y%C3%B6netmelik-TBDY--2018-666666?style=flat-square&labelColor=1A1A1A)](#içindeki-fizik)

**Mimarlar için tarayıcıda çalışan interaktif 3D deprem simülasyonu ve yapısal değerlendirme aracı — kurulum yok.** Betonarme bir binayı parametrik kur, kayıtlardan esinlenen sentetik bir dalga uygula — 2023 Kahramanmaraş, 1999 İzmit, 1995 Kobe, 1994 Northridge — ve gerçek zamanlı tepkisini izle: salınım, çatlama, yumuşak kat mekanizması, sıvılaşma, göçme. Ekrandaki her sayı, JavaScript'te canlı koşan gerçek bir zaman-tanım-alanı yapısal analizden gelir ve TBDY-2018'e göre denetlenir.

> **Kod, [MIT Lisansı](LICENSE) altında açık kaynaktır.** Çalıştır, fork'la, binaları kır.

![Göçme testi — Kahramanmaraş 2023'ten esinlenen sentetik dalga altında zayıf bina: canlı hasar olaylarıyla pancake göçme](media/collapse-pancake.jpg)

**Bu gerçek, açık ve geliştirilmekte olan bir araç — mimarlar tarafından, ön tasarım evresi için yapıldı.** 19 sürümden geçerek büyüdü (private repo'nun adı harfiyen v19) ve basit bir dertten doğdu: sismik davranışı en çok belirleyen kararları — kat sayısı, açıklıklar, perde düzeni, yumuşak zemin katlar — mimarlar, daha hiçbir mühendis model kurmadan verir. AfterShock bu kararların sonuçlarını saniyeler içinde, el sallamayla değil gerçek fizikle görünür kılar. Geliştirmeye devam ediyoruz; issue, fork ve katkılar başımızın üstüne.

---

## Sallanışını izle

<p align="center">
  <a href="media/aftershock-collapse-kahramanmaras2023.mp4">
    <img src="media/collapse-early-events.jpg" width="640" alt="Göçme senaryosu önizleme — tam MP4 için tıkla">
  </a>
</p>

*Göçme senaryosu Kahramanmaraş 2023'ten esinlenen sentetik dalgayla çalışır. MP4'ü izlemek için önizlemeye tıkla.*

| Film | Ne gösteriyor |
|---|---|
| [`media/aftershock-collapse-kahramanmaras2023.mp4`](media/aftershock-collapse-kahramanmaras2023.mp4) | **Göçme testi** — Kahramanmaraş'tan esinlenen sentetik dalga altında zayıf 5 katlı bina |
| [`media/aftershock-elastic-izmit1999.mp4`](media/aftershock-elastic-izmit1999.mp4) | **Elastik tepki** — İzmit'ten esinlenen sentetik dalga altında 5 katlı apartman |

---

## Dene

**Yerelde** (herhangi bir statik sunucu yeter — uygulama saf vanilla JS + CDN'den Three.js; build yok, bundler yok, package.json yok):

```bash
cd AfterShock
python3 -m http.server 8080
# http://localhost:8080 aç
```

Uygulama içinde hızlı başlangıç: **Build Structure → Start Test.** Sonra **Settings**'i açıp kırmaya başla — *Collapse Scenario* preset'ini seç, zeminden kolon kes, etriyeyi seyrelt, zemini yumuşat.

---

## Neler yapabilirsin

- **Saniyeler içinde bina kur** — kat sayısı, bodrum, X/Y bağımsız aks açıklıkları, kolon/kiriş kesitleri, beton sınıfı, donatı oranı, perdeler, asansör çekirdeği, balkonlar, döşeme tipi. 2 katlı dükkândan 12 katlı kuleye sekiz hazır preset.
- **Depremini seç** — Türkiye depremlerinden esinlenen altı sentetik dalga (Kahramanmaraş 2023, İzmit 1999, Erzincan 1939, Bingöl 2003, Van 2011, Elazığ 2020), diğer depremlerden esinlenen dört sentetik dalga (Northridge 1994, Kobe 1995, Şili/Maule 2010, Nepal 2015) ya da sentetik spektrum dalgası. Mw + faya yakınlık + zemin sınıfından yaklaşık GMPE ile PGA türet.
- **Tepkiyi canlı izle** — çatı yer değiştirmesi, göreli kat ötelemesi, taban kesme, zemin ivmesi, gelen dalga tipi (P / S / Rayleigh / Love), rezonans kontrolü, sabit ölçekli kuvvet–yer değiştirme grafiğinde histerezis.
- **Gerçekçi kır** — uygulama hatası preset'leri (seyrek etriye, beton farklılığı, segregasyon, eksik donatı), zeminden kesilen kolonlar, yumuşak zemin katlar, sıvılaşma riskli zemin. Hasar olay günlüğünün dolmasını izle.
- **Onar** — planda kolonlara tıklayıp perdeye çevir, bodrum ekle, radye/kazıklı temele geç ya da binayı izolatöre (LRB / FPS / HDRB) oturt, taban kesmenin düşüşünü gör.
- **Kararı oku** — mimar odaklı performans raporu: güvenlik katsayısı, kat kat drift tablosu, hasar zaman çizelgesi, gerekçeli zayıf yön ve TBDY referanslı güçlendirme önerileri.

| | |
|---|---|
| ![Elastik tepki — 5 katlı bina](media/ui-overview-elastic.jpg) | ![Zayıf bina kuruldu — daha deprem başlamadan yumuşak kat uyarısı](media/collapse-scenario-built.jpg) |
| **Elastik tepki** — İzmit'ten esinlenen dalga altında 5 katlı apartman. | **Uçuş öncesi uyarılar** — zayıf senaryo daha sarsıntı başlamadan işaretleniyor. |
| ![Test başladıktan saniyeler sonra hasar olayları](media/collapse-early-events.jpg) | ![Sonrası — histerezis ve olay günlüğü](media/collapse-aftermath.jpg) |
| **Göçme sırasında** — olay günlüğü hasar ve göçme sırasını gösterir. | **Sonrası** — olay günlüğü ve tepki grafiği görünür. |

---

## İçindeki fizik

Bu hazır bir animasyon değil — canlı bir yapısal model. Her karede:

```
yer hareketi girdisi →  Newmark-Beta zaman entegrasyonu (β=0.25, γ=0.5),
                        kayma-çerçevesi MDOF model, çatlak kesit rijitlikleri
                        (TBDY-2018 Tablo 4.2)
                     →  tridiagonal rijitlik sistemi her adımda Thomas
                        algoritmasıyla çözülür
                     →  eleman kontrolleri: kolon kesme/eksenel kapasite,
                        P-M etkileşimi, kiriş ve perde hasar indeksleri
                     →  TBDY-2018 düzensizlik kontrolleri: yumuşak kat
                        (Tablo 3.6), burulma (CR-CM dışmerkezliği),
                        perde alanı oranı ΣAw/ΣAp, %2 drift sınırı
                     →  karar + hasar olayları + 3D görseller
```

**Dürüst sınırlar:** bu bir ön tasarım değerlendirme aracıdır, lisanslı analiz paketi değildir. GMPE-türevi PGA yaklaşıktır — gerçek SS/S1 için resmi AFAD tehlike haritasını kullanın. Nihai yapısal tasarım daima yetkili bir inşaat mühendisi gerektirir. Rapor bunu bilerek kalın harflerle söyler.

---

## Mimari

```
index.html   DOM panelleri, HUD, rapor modalı     (~540 satır)
style.css    koyu arayüz, responsive, rapor grid  (~2400 satır)
app.js       TEK sınıf: AfterShock                (~9000 satır)
             ├─ Three.js sahne, bina üreteci, hasar görselleri
             ├─ Newmark-Beta motoru + eleman kontrolleri (saf JS)
             ├─ TBDY-2018 kural kontrolleri
             └─ HUD, grafikler, rapor, plan editörü (gumball dahil)
build.py     deploy için opsiyonel minify (jsmin + güvenli CSS minify)
wrangler.jsonc  Cloudflare Workers dağıtımı (statik varlıklar)
```

Bilinçli bir karar: **framework yok, build adımı yok, bağımlılık yok** (CDN'den Three.js hariç). Plan editörü ayrıca not ister: **Plan View**'da 2D yapısal plan + **gumball** — kolonları tekil taşı/boyutlandır/döndür, kolonu perdeye çevir, kiriş sil — 3D model ve analiz anında güncellenir.

---

## Kendi kopyanı yayınla

```bash
pip install jsmin && python3 build.py   # ./dist içine minified kopya
npx wrangler deploy                     # ./dist'i statik varlık olarak sunar
```

Varsayılan dağıtım workers.dev adresini kullanır. Özel bir alan adı kullanmak için Wrangler yapılandırmasına bir route ekle. GitHub Pages / Netlify gibi herhangi bir statik host da olur.

---

## Yol Haritası (açık — katkılar memnuniyetle)

- ~~İngilizce arayüz.~~ ✅ tamam — bu public sürüm için tamamen çevrildi.
- **Kalan kod yorumlarının çevirisi** (birkaç yüz Türkçe satır içi yorum duruyor; davranışı etkilemiyor).
- **Rapor cilası** — performans raporunu PDF olarak dışa aktarma.
- **Pushover eğrisi** — zaman-tanım-alanı koşusunun yanına statik itme eğrisi.
- **Kayıt kütüphanesi** — daha fazla yer hareketi, spektrum uyumlu ölçekleme.
- **Mobil UX** — paneller telefonda çalışıyor; 3D sahne dokunmatik-öncelikli kontrol hak ediyor.
- **Doğrulama defteri** — kanonik çerçevelerde AfterShock sonuçlarının referans bir yapısal paketle yan yana karşılaştırması.

Yapı mühendisiysen ve bir şey gözüne battıysa — lütfen issue aç. Bu aracın istediği inceleme tam olarak bu.

---

## Araçlar ve Krediler

| Araç | Rol |
|---|---|
| [Three.js](https://threejs.org/) (0.161.0) | 3D render |
| Vanilla JavaScript | Geri kalan her şey — motor, arayüz, grafikler; sıfır framework |
| [TBDY-2018](https://www.resmigazete.gov.tr/eskiler/2018/03/20180318M1-2.htm) | Türkiye Bina Deprem Yönetmeliği — kural tabanı |
| Claude / Claude Code (Anthropic) | 19 sürüm boyunca AI eş-mühendis |
| [jsmin](https://pypi.org/project/jsmin/) · Python | Opsiyonel build/minify adımı |
| [Cloudflare Workers](https://workers.cloudflare.com/) | Canlı demo host'u |

---

## Lisans

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="images/brand/cca-mono-dark.svg">
    <img src="images/brand/cca-mono.svg" width="120" alt="Creative Computational Architecture — CCA">
  </picture>
</p>

<p align="center">
  <a href="LICENSE"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="images/brand/license-mit-dark.svg">
    <img src="images/brand/license-mit.svg" width="400" alt="Lisans: MIT">
  </picture>
</p>

[MIT](LICENSE) — ticari dahil her kullanım serbest. Atıf takdir edilir.

<p align="center"><sub>© 2026 Creative Computational Architecture — Caglar Celik Architects (CCA)</sub></p>
