# Signing-architectuur: hoe traadt de bot autonoom?

De kernvraag: een browser wallet toont per transactie een popup. Een bot die om
03:14 een trailing stop moet uitvoeren kan daar niet op wachten. Dus waar leeft
de sleutel die tekent?

Dit document zet de vier opties naast elkaar. Het is geen juridisch advies — de
regelgeving hieronder is de reden om een advocaat te spreken vóór je gebruikers
aanneemt, niet in plaats daarvan.

---

## A. Zelf een wallet hosten per gebruiker (custodial)

Je genereert server-side een keypair per gebruiker, versleutelt hem, en de
gebruiker stort er SOL op. De bot tekent zelfstandig.

Dit is wat de Telegram-bots doen: BonkBot, Trojan, Photon, Maestro. Het werkt,
het is de simpelste UX, en het is technisch in een weekend te bouwen.

**Waarom ik het je toch afraad, in deze volgorde:**

**1. Je houdt geld van klanten aan.** Onder MiCA is "bewaring en beheer van
cryptoactiva namens cliënten" een vergunningplichtige dienst. In Nederland
vergunt de AFM, met DNB op het prudentiële deel: kapitaaleisen, geschiktheids-
toetsing van bestuurders, bewaarbeleid, rapportageverplichtingen. Voor een
solo-project naast een baan is dat geen formaliteit maar een bedrijfsplan op
zich. En let op: dit gaat niet weg door het "gewoon niet aan te vragen" — het
gaat over wat je feitelijk doet, niet wat je jezelf noemt.

**2. Je wordt een honeypot.** Eén server, alle sleutels. Elke custodial trading
bot die gehackt is verloor niet een deel maar alles, in één keer. Je zou minimaal
nodig hebben: sleutels in een KMS of HSM, een geïsoleerde signing-service die
verder niets doet, sleutels nooit langer dan nodig in geheugen, volledige audit
logging, en een limiet per wallet per tijdseenheid zodat een lek te stoppen is.
Dat is een securityproject naast je tradingproject.

**3. Er komt een tweede vergunningvraag bij.** Als jouw AI bepaalt wát er gekocht
wordt en dat ook uitvoert, lijkt dat op vermogensbeheer. Ook "portefeuillebeheer
van cryptoactiva" en "advies over cryptoactiva" staan als aparte diensten in
MiCA. Full-auto trading raakt dus twee vergunningplichtige activiteiten tegelijk,
niet één.

**Wanneer wél:** als je met je eigen geld en je eigen wallet handelt. Dan is er
geen cliënt, geen bewaring en geen beheer. Voor fase 2 is dit precies de goede
route.

---

## B. Gedelegeerd tekenen via embedded wallet infra (aanbevolen voor gebruikers)

Partijen als **Turnkey**, **Privy**, **Phantom Embedded Wallets**, Dynamic en
Crossmint bieden wallets waarbij de sleutel in een secure enclave leeft en jij
hem nooit ziet. Jouw backend vraagt een handtekening aan; een policy engine
beslist of dat mag.

Het verschil met A zit hem in wat je kunt. Bij Turnkey definieer je beleid als:
alleen het Jupiter-programma, alleen deze mints, maximaal X SOL per dag,
alleen binnen dit tijdvenster. Bij Privy delegeert de gebruiker expliciet
tekenbevoegdheid aan jouw server voor een afgebakende set acties, en kan die
delegatie zelf weer intrekken.

**Wat dit oplost:**

- De bot tekent autonoom. Geen popup per trade.
- Je hebt geen ruwe private key, dus een breach van jouw server geeft geen
  ongelimiteerde toegang tot fondsen.
- De schade bij misbruik is begrensd door het beleid, niet door hoe snel je het
  merkt.
- De gebruiker kan de delegatie intrekken zonder jou nodig te hebben.

**Wat het niet oplost:** de vraag of jij aan portefeuillebeheer doet. Als de AI
beslist en uitvoert namens een cliënt, blijft dat een aparte discussie. Ook is de
grens tussen "gedelegeerd tekenen" en "bewaring" juridisch precies de plek waar
je een specialist voor nodig hebt.

**Kosten:** prijs per wallet per maand. Dat schaalt mee met je omzet, wat gunstig
is, maar het hoort wel in de unit economics naast de API-kosten.

---

## C. Smart account met bestedingslimiet (Squads)

De gebruiker maakt een Squads smart account aan en voegt jouw bot-key toe als
member met een *spending limit*: maximaal X SOL per periode, eventueel beperkt
tot bepaalde instructies. De gebruiker blijft eigenaar en kan het lidmaatschap
op elk moment intrekken.

Dit is de meest crypto-native oplossing. De limiet staat on-chain afgedwongen,
niet in jouw code. Jij kunt letterlijk niet meer dan wat de gebruiker heeft
toegestaan, en dat is verifieerbaar zonder jou te vertrouwen.

**Nadelen:** meer on-chain complexiteit, hogere compute per trade omdat swaps via
het smart account lopen, en de gebruiker moet eerst een smart account opzetten.
Die extra stap kost je conversie bij precies het type gebruiker dat een
memecoin-bot zoekt.

Voor een product dat zich richt op serieuze bedragen is dit sterker dan B. Voor
een product waar mensen 2 SOL in gooien is de drempel te hoog.

---

## D. SPL token delegate (klinkt goed, past niet)

Solana kent native delegatie: de eigenaar van een token account kan met `approve`
een andere authority toestaan tot een vast bedrag, en dat met `revoke` weer
intrekken. Op papier precies wat je zoekt.

In de praktijk niet bruikbaar voor deze use case. Voor kopen zou je wSOL moeten
delegeren, en de swap-transacties die Jupiter bouwt gaan ervan uit dat de eigenaar
tekent, niet een delegate. Je zou de routing zelf moeten herbouwen om dit te laten
werken, en dan geef je het grootste voordeel van Jupiter op.

Wel bruikbaar als noodrem-onderdeel: een gebruiker die `revoke` aanroept sluit je
buiten, ongeacht wat jouw server doet.

---

## Advies

**Fase 2 — echte trades met je eigen geld.** Optie A, maar dan met je eigen
wallet. Geen cliënt, geen bewaring, geen vergunningvraag. Sleutel lokaal of in een
KMS, en de engine leert traden met echt geld en echte slippage voordat er ook maar
één gebruiker in beeld is.

**Fase 3 — eerste gebruikers.** Optie B. Niet omdat het makkelijker is dan A,
maar omdat het de twee dingen wegneemt die je bedrijf kunnen beëindigen: één
breach die alles meeneemt, en het aanhouden van andermans geld zonder vergunning.

**Overweeg C** zodra je gebruikers met serieuze bedragen krijgt.

**En overweeg serieus of je full-auto wel wilt.** Een product dat signalen levert
en de gebruiker laat tekenen, ontwijkt zowel de bewaringsvraag als de
beheersvraag. Het is een minder spannende pitch, maar het is een verkoopbaar
abonnement in plaats van een vergunningtraject. Dat is precies het verschil tussen
"MemeRadar AI" als intelligence-product en als trading-dienst.

---

## Zo houd je de keuze open

Bouw de executielaag achter één interface, dan is de beslissing later een
implementatie in plaats van een verbouwing:

```ts
export type SwapRequest = {
  inputMint: string;
  outputMint: string;
  amount: number;        // base units
  slippageBps: number;
  reason: string;        // gaat mee de audit log in
};

export type SwapResult = {
  signature: string;
  inAmount: number;
  outAmount: number;
  priceImpactPct: number;
};

export interface Signer {
  /** Publieke key waarvoor getekend wordt. */
  publicKey(): Promise<string>;

  /** Voert de swap uit, of weigert met een reden die de policy engine geeft. */
  swap(request: SwapRequest): Promise<SwapResult>;

  /** Wat deze signer maximaal mag, zodat de engine niet iets probeert dat toch wordt geweigerd. */
  limits(): Promise<{ maxSolPerTrade: number; maxSolPerDay: number; remainingToday: number }>;
}
```

Implementaties: `LocalKeypairSigner` (fase 2, jouw eigen wallet),
`TurnkeySigner` of `PrivySigner` (fase 3), `SquadsSigner` (later).

De trade engine roept alleen `swap()` aan en weet niet waar de sleutel leeft.
De paper trading engine in [../src/paper/engine.ts](../src/paper/engine.ts) is nu
al zo geschreven: hij bepaalt wát er moet gebeuren en tegen welke prijs, maar
tekent niets.
