# coingrabbering

Solana token intelligence: scanner, multi-source risk engine, scoring en paper trading.

**Fase 1 doet met opzet geen echte trades.** Er wordt niets ondertekend, geen wallet
gekoppeld en geen private key aangeraakt. Het doel van deze fase is een dataset:
duizenden beoordeelde tokens met een geregistreerde uitkomst, zodat de thresholds
en later een ML-model op echte cijfers gebaseerd zijn in plaats van op gevoel.

## Draaien

Node 24 of hoger. Geen dependencies, geen build-step, geen database-server:
Node draait de TypeScript direct en SQLite zit in de runtime.

```bash
npm run init
```

```bash
npm run analyze -- DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263
```

```bash
npm run scan -- --mode aggressive
```

```bash
npm run run
```

`npm run run` is de continue loop: scannen, beoordelen, papieren posities openen
en beheren. Stoppen met Ctrl+C, hij maakt de lopende ronde af.

| Commando | Wat het doet |
|---|---|
| `npm run init` | Database + demo-account aanmaken |
| `npm run account` | Balans, positiegrootte en max verlies in euro |
| `npm run scan` | Eén scan, alleen analyseren |
| `npm run scan -- --trade` | Scan plus papieren posities openen |
| `npm run analyze -- <mint>` | Eén token volledig doorlichten |
| `npm run run` | Continue paper trading loop |
| `npm run report` | Portefeuille, verdicts, block-redenen |
| `npm run calibrate` | Klopten de beoordelingen? Uitkomst per gate |
| `npm run positions` | Open en gesloten posities |
| `npm run web` | Dashboard op http://127.0.0.1:8787 |
| `npm test` | Unit tests |
| `npm run smoke` | Integratietest tegen live API's |

## API keys

Geen enkele nodig. DexScreener, RugCheck en Jupiter draaien op publieke
endpoints, GoPlus werkt keyless met een rate limit. `.env` kent optionele
sleutels voor Birdeye (extra security layer) en GoPlus (hogere limieten);
zonder sleutel wordt die bron overgeslagen en draait de rest gewoon door.

## Hoe het werkt

```
discovery  ->  marktdata  ->  voorselectie  ->  security  ->  route  ->  score  ->  paper trade
```

**Discovery** haalt Solana-tokens op bij DexScreener. De publieke endpoints geven
gepromote en recent bijgewerkte tokens, niet letterlijk elke nieuwe pool. Voor
echte new-pool detectie hangt hier later een Helius- of Bitquery-stream naast;
de rest van de pipeline verandert daar niet van.

**Voorselectie** filtert op data die er toch al is. Security-checks en
route-quotes kosten meerdere API-calls per token; die verspil je niet aan een
pool van acht mille.

**Security** komt van RugCheck, GoPlus en optioneel Birdeye tegelijk, samengevoegd
met worst-case-wint. Als bronnen elkaar tegenspreken over mint- of freeze-authority
is dat zelf een signaal, en wordt het als risico geregistreerd.

**Route** is een round-trip via Jupiter: koop voor 0,5 SOL en verkoop hetzelfde
bedrag meteen terug. Wat je overhoudt is wat de markt je echt geeft. Een pool met
$2M op papier kan hier alsnog 30% verlies opleveren, en een token dat wel te kopen
maar niet te verkopen is valt er direct doorheen.

**Score** bestaat uit twee losse getallen. De opportunity score kijkt naar momentum,
volume-versnelling, koopdruk, liquiditeitskwaliteit en tractie. De rug risk score
kijkt naar authorities, holderconcentratie, liquiditeit, creator- en LP-gedrag.
Risico verlaagt de trade score multiplicatief; het wordt er niet vanaf getrokken.

Daarnaast staan er **hard blocks** boven de score. Een actieve mint- of
freeze-authority, een creator met een te groot belang, een pool die te dun is om
uit te stappen: die blokkeren de trade ongeacht hoe hoog de opportunity score is.
Dat is het hele punt van de opzet.

## Outcome tracking: waarom dit het belangrijkste onderdeel is

Een scanner die tokens beoordeelt en daarna vergeet, produceert meningen. Elke
beoordeling — ook een geblokkeerde — krijgt daarom drie follow-ups: na 1 uur,
6 uur en 24 uur wordt gemeten wat er werkelijk gebeurde.

Er wordt élke ronde gemeten, niet alleen op de horizon zelf. Dat is nodig om de
**piek** te kennen. Een token dat tussendoor +80% deed en daarna terugzakte was
wel degelijk een kans: een take profit op +20% had gewonnen. Op alleen de
eindprijs afgaan telt de helft van je winnaars als mislukking.

Uitkomsten zeggen daarom twee dingen tegelijk:

| | betekenis | gemeten op |
|---|---|---|
| `RUG` | pool verdwenen, of liquiditeit -80%, of koers -85% | eindstand |
| `DUMP` | -30% of lager | eindstand |
| `PUMP` | piek +25% of hoger | hoogste punt |
| `MOON` | piek +100% of hoger | hoogste punt |
| `FLAT` | de rest | — |

Een token dat +150% deed en daarna rugde is een `RUG`. Het lot gaat voor de kans.

`npm run calibrate` maakt hier de tabellen van waar de thresholds op bijgesteld
horen te worden:

- **Per verdict** — bevat `BLOCKED` inderdaad veel `RUG` en weinig `MOON`?
- **Per blokkade-reden** — een gate waarbij veel tokens alsnog pompten kost je
  kansen in plaats van dat hij risico weghaalt.
- **Per score-bucket** — hier lees je af waar `minTradeScore` hoort te staan.
- **Per risk-band** — idem voor `maxRugRisk`.
- **Gemiste rugs** — tokens die door de gates kwamen en alsnog rugden. De duurste
  fouten, en de enige lijst die je echt wakker moet houden.

Dit is tegelijk de gelabelde dataset waar een ML-model later op traint, en de
publiek verifieerbare track record die dit product onderscheidt van een scanner
die alleen mooie scores laat zien.

## Webapp

```bash
npm run web
```

Dashboard op **http://127.0.0.1:8787**, ververst zichzelf elke 8 seconden. Geen
dependencies, geen build-step: één HTML-bestand en de ingebouwde http-server van
Node.

Het draait als apart proces naast de scanner. SQLite staat in WAL-modus, dus
lezen en schrijven tegelijk gaat prima:

```bash
npm run run
```

in de ene terminal, `npm run web` in de andere.

De webapp is **alleen-lezen** en haalt zelf geen externe API's op — alles komt
uit de database die de scanner vult. Daardoor kost het openhouden van de pagina
geen rate limit, en blijft hij werken als de scanner even stilligt.

Wat je ziet:

- **Equity, rendement en ongerealiseerd resultaat** in euro, met het rendement
  gemeten in SOL zodat de koersbeweging je cijfers niet vertroebelt.
- **Open posities** met live P/L, hoeveel er nog openstaat na take profits, waar
  de stop staat en hoe lang geleden de positie voor het laatst gemarkeerd is.
- **Gesloten posities** met de reden waarom de engine eruit stapte.
- **Beste kansen** van de laatste 24 uur, met de eerste blokkade-reden erbij.
- **Scannerstatus** linksboven: groen als er nu een ronde loopt, oranje bij een
  recente ronde, rood als er meer dan vijf minuten niets gebeurd is.

De server luistert bewust alleen op `127.0.0.1`. Deze pagina toont je
portefeuille en je strategie; die hoeft niet op je wifi-netwerk beschikbaar te
zijn. Wil je hem van buiten bereiken, zet er dan een reverse proxy met
authenticatie voor — `WEB_HOST` en `WEB_PORT` zijn instelbaar.

## Continu draaien

Uitkomsten meten werkt alleen als het ding blijft draaien. Een ronde die niet
draait is een meting die je nooit meer kunt doen.

**Windows** — als taak die bij inloggen start, met herstart na een crash:

```bash
powershell -ExecutionPolicy Bypass -File scripts/install-task.ps1
```

Daarna `Start-ScheduledTask -TaskName coingrabbering`. Logs komen in `logs/`.
Let op: dit draait alleen zolang je bent ingelogd en de machine wakker is —
Windows-slaapstand pauzeert hem.

**VPS** — de betrouwbare optie. [`scripts/coingrabbering.service`](scripts/coingrabbering.service)
is een kant-en-klare systemd unit; de instructies staan er in de kop bij.

## Trading modes

Drie profielen in [src/config.ts](src/config.ts), elk met eigen hard gates:

| | conservative | balanced | aggressive |
|---|---|---|---|
| min. liquiditeit | $500.000 | $100.000 | $50.000 |
| min. pool-leeftijd | 7 dagen | 6 uur | 15 min |
| max. top-10 holders | 40% | 50% | 60% |
| max. creator | 5% | 10% | 20% |
| max. exit impact | 1,5% | 3% | 5% |
| max. rug risk | 20 | 35 | 45 |

De getallen zijn startpunten, geen waarheid. Ze horen na een paar duizend paper
trades bijgesteld te worden — daar is `npm run report` voor, met name de tabel
"waarom tokens afvallen".

## Position manager

Take profit in stukken zodat een deel meeloopt met een doorloop naar boven:
25% op +20%, 25% op +35%, 25% op +50%, en de rest op een trailing stop waarvan
de afstand meebeweegt met de volatiliteit (8/12/18%). De stop begint op -12%,
schuift naar -2% bij +10% winst, naar +5% bij +20%, en gaat boven +40% over op
trailing. De stop beweegt nooit omlaag.

## Demo-account en positiegrootte

Je begint met een demo-account van €1000. Dat bedrag wordt bij het openen
eenmalig omgerekend naar SOL en dan vastgezet — de administratie loopt in SOL,
want dat is waarin gehandeld wordt, en euro's zijn presentatie.

Dat onderscheid is geen muggenzifterij. Als SOL 20% stijgt, gaat je euro-equity
mee omhoog zonder dat je één goede trade deed. `npm run account` splitst het
daarom uit: rendement in SOL is wat de engine deed, rendement in euro is wat je
portemonnee ervan merkte, en het verschil is de SOL-koers.

De eurokoers komt van EURC via Jupiter — dezelfde bron als de rest, geen aparte
FX-provider.

**"10% per trade" is dubbelzinnig**, en het verschil is bij een stop van -12%
een factor acht. Daarom is het een expliciete schakelaar in plaats van een
default die je overkomt:

| `PAPER_SIZING` | betekenis bij €1000 | positie | max verlies |
|---|---|---|---|
| `fixed` + `PAPER_POSITION_PCT=10` | 10% gaat de trade in | €100 | €12 |
| `risk` + `PAPER_RISK_PER_TRADE_PCT=2` | 2% staat op het spel | €167 | €20 |

`fixed` is het intuïtiefst. `risk` is wat traders bedoelen: je verlies per trade
is constant, ongeacht waar de stop staat — zet je de stop dichterbij, dan wordt
de positie automatisch groter.

`PAPER_MAX_POSITION_PCT` (standaard 25%) begrenst beide, zodat een ruime
risico-instelling niet stilzwijgend je halve portefeuille in één memecoin zet.

```bash
npm run account
```

Dat commando rekent je instellingen om naar euro's en waarschuwt als ze niet
kloppen — bijvoorbeeld als 5 posities samen meer vragen dan je balans.

Opnieuw beginnen met een andere startbalans:

```bash
npm run account -- --reset --eur 500 --confirm
```

Dat wist alleen de papieren trades. De scanner-data en de uitkomsten blijven
staan, want die zijn onafhankelijk van hoeveel geld je fictief inzet.

De kill switch stopt nieuwe posities bij drie verliezers op rij, bij een
portefeuille meer dan 30% onder start, of als de cash opdroogt.

Alle regels staan in [src/paper/positions.ts](src/paper/positions.ts) en zijn puur:
geen database, geen netwerk, volledig gedekt door
[tests](src/paper/positions.test.ts).

## Kostenmodel

Paper fills zijn niet gratis. Elke fill krijgt de gemeten price impact uit de
Jupiter-quote, plus aangenomen slippage, plus een fee per swap. Zonder die kosten
ziet elke backtest er beter uit dan de werkelijkheid.

Alle prijzen worden bijgehouden in SOL per token in UI-eenheden. Jupiter quoteert
in base units; die twee door elkaar halen scheelt een factor 10^decimals en zet
elke positie meteen op -100%. `npm run smoke` bewaakt precies dat.

## Wat hier nog niet in zit

- **Echte trades.** Geen wallet, geen signing, geen swaps. Zie hieronder.
- **ML.** Een model trainen heeft pas zin met een gelabelde dataset, en die
  bestaat na deze fase. De snapshots worden daar nu al voor weggeschreven.
- **New-pool detectie in realtime.** Vereist een RPC-stream in plaats van polling.
- **LLM-uitleg.** De rule engine levert de cijfers en de redenen; een model mag
  daar later een leesbaar verhaal van maken, maar niet bepalen wat er gekocht wordt.

## Volgende beslissing: signing-architectuur

Autonoom traden kan niet met een browser wallet die per transactie een popup
toont. De opties staan in [docs/signing.md](docs/signing.md); die keuze bepaalt
de architectuur, de aansprakelijkheid en het verdienmodel, en hoort gemaakt te
zijn voordat er ook maar één echte swap gebouwd wordt.
