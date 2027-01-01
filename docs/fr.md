# Denon / Marantz AVR

Contrôlez un ampli-tuner (AVR) Denon ou Marantz depuis Gladys : alimentation, volume, muet et
source. Compatible avec le protocole « AVR Control » partagé par (presque) toute la gamme des
amplis réseau Denon/Marantz — pas limité à un modèle précis.

## Vue d'ensemble

L'intégration parle directement à votre ampli sur le réseau local (Telnet, port TCP 23) — pas
de compte cloud, pas besoin d'internet (seules la détection optionnelle des coupures pub des radios,
et les titres de quelques stations comme OUI FM, passent par internet : voir « Coupures pub des
radios »). L'ampli pousse lui-même chaque changement d'état
(alimentation, volume, muet, source) dès qu'il se produit, que ce soit depuis Gladys, la
télécommande physique ou l'application Denon/HEOS, si bien que le tableau de bord reste
synchronisé en temps réel.

Voici ce qui apparaît par ampli :

- **Alimentation** — marche/arrêt, contrôlable. Uniquement la **zone principale** (ou la zone
  choisie dans la Configuration, voir « Zone » ci-dessous) : allumer l'ampli depuis Gladys ne peut
  plus le réveiller sur la Zone 2, et l'éteindre ne coupe plus une Zone 2 en cours d'écoute (sauf
  dans le cas limite décrit plus bas, « Limite connue »).
  Les amplis **sans zones** (amplis et chaînes stéréo réseau : par exemple le Marantz PM7000N,
  les M-CR610/611, le Denon DRA-100) n'ont pas de commandes d'alimentation de zone, seulement
  `PWON`/`PWSTANDBY` pour l'appareil entier. L'intégration lit le nombre de zones que l'ampli
  déclare dans sa page `Deviceinfo.xml` (HTTP, port 80 ou 8080) : une zone, c'est
  `PWON`/`PWSTANDBY` ; deux ou plus, les commandes de zone. Sans cette page, elle se fie aux
  réponses Telnet : `PWON`/`PWSTANDBY` seulement si l'ampli répond à la question d'alimentation
  de l'appareil entier et ni à celle de la zone principale (posée deux fois) ni à celle de la
  Zone 2. Dans le doute, elle garde les commandes de zone, et une réponse de la Zone 2 ou de la
  Zone 3 veut toujours dire « avec zones », quoi que dise la page. Seul « avec zones » est retenu
  dans les données de l'intégration (pour cet appareil et cette adresse IP, effacé avec
  l'appareil), donc aussi après un redémarrage ; « sans zones » est redécidé à chaque démarrage.
  Limite connue : un ampli home-cinéma sans cette page qui perd les trois réponses de zone à une
  connexion, tant qu'il n'en a jamais donné aucune (sa toute première connexion, ou une suivante
  avant qu'une réponse de zone ait été retenue), est pris pour un ampli sans zones jusqu'à ce qu'il en donne une. Le
  choix est
  noté dans les logs (« power mode is now … ») et affiché par « Tester la connexion » ; chaque
  commande d'alimentation est notée (niveau info) avec la commande exacte envoyée. Vérifié sur les
  protocoles publiés et des amplis simulés, pas encore sur un vrai PM7000N.
- **Volume** — contrôlable. En Telnet, la valeur est le nombre de volume de l'ampli lui-même, de
  0 à 98 (1 = 1 dB, 80 = 0 dB ; les demi-crans comme 40,5 s'affichent tels quels) : Gladys montre ce
  qu'affiche l'ampli (avec l'affichage du volume en absolu « 0-98 » ; l'affichage en dB vaut ce
  nombre moins 80). 99 et 100 sont envoyés comme 98. Jusqu'à la 1.2.0, l'échelle 0-98 était
  étirée sur 0-100, donc à partir de 25 Gladys affichait un de plus que l'ampli (forum, Marantz
  PM7000N). **Une scène, un volume d'annonce ou un volume enregistré joue maintenant plus fort
  pour le même nombre : +1 dB de 26 à 75 et à 99, +2 dB de 76 à 98** (par exemple 90 envoyait
  `MV88` avant la 1.2.1, `MV90` maintenant) ; 0 à 25 et 100 ne changent pas. Pour retrouver
  l'ancien niveau, baissez le nombre de 1 (26-75) ou de 2 (76-98). Un demi-cran (25,5) est arrondi
  quand Gladys le règle (`MV26`). Le curseur de Gladys va toujours jusqu'à 100, mais en Telnet
  tout ce qui dépasse 98 vaut 98. La bascule HEOS ci-dessous garde l'échelle 0-100 de HEOS. Sur un appareil équipé HEOS, si le contrôle Telnet
  classique n'est pas joignable du tout (voir « Support HEOS » ci-dessous — c'est le cas d'une
  enceinte HEOS autonome, pas d'un vrai ampli-tuner), Volume/Volume +/Volume - basculent
  automatiquement sur les commandes HEOS.
- **Muet** — marche/arrêt, contrôlable. Même bascule vers HEOS que Volume ci-dessus quand le
  Telnet n'est pas joignable.
- **Source** — un menu déroulant des codes d'entrée de l'ampli (ex. `TUNER`, `BD`, `NET`),
  directement sur le tableau de bord. L'action **Sélectionner l'entrée** décrite ci-dessous fait
  exactement la même chose et reste disponible en alternative — utile si votre instance Gladys
  est sur une version plus ancienne qui n'affiche pas encore le menu déroulant. Vous pouvez
  renommer ou masquer des entrées — voir Configuration ci-dessous.
- **Index de source** — le même contrôle de source, mais sous forme de nombre plutôt qu'un menu
  déroulant : 0 correspond à la première entrée actuellement affichée dans le menu Source
  ci-dessus, 1 à la deuxième, etc. Si vous masquez une entrée (voir Configuration ci-dessous),
  tout ce qui suit se décale d'un cran — la numérotation correspond toujours à ce qui est
  réellement visible dans le menu au moment donné. Cette fonctionnalité existe pour les
  **scènes** : voir « Automatiser la source/le mode sonore depuis une scène » ci-dessous pour
  savoir si vous en avez besoin, selon votre version de Gladys.
- **Mode sonore** — un menu déroulant des modes surround/sonores (ex. `MOVIE`, `STEREO`,
  `PURE DIRECT`). Moins uniforme d'un ampli à l'autre que les autres contrôles — si un mode que
  vous utilisez depuis la télécommande n'apparaît pas, il manque probablement à la liste
  générique fournie par cette intégration.
- **Lecture / Pause / Suivant / Précédent** — des boutons qui contrôlent la lecture sur une
  source réseau/USB/streaming (Qobuz, Spotify Connect, TIDAL, radio internet...). Sans effet
  sur une source qui n'est pas un lecteur (une entrée TV, par exemple). **Il faut une carte
  Musique, pas la liste d'appareils classique** : sur votre tableau de bord, ajoutez une carte et
  choisissez le type **Musique**, puis cet ampli comme appareil — c'est ce qui affiche
  réellement les boutons lecture/pause/suivant. Dans la liste d'appareils classique, ils
  apparaissent juste comme des lignes sans valeur visible, c'est normal à cet endroit. Sur un
  ampli équipé HEOS, ces boutons passent par HEOS dès que possible, car c'est le seul chemin qui
  fonctionne réellement pour les sources gérées par HEOS comme Qobuz ou Spotify Connect — voir
  « Support HEOS » ci-dessous.
- **En cours de lecture** — une ligne « Artiste - Titre » en lecture seule, renseignée
  automatiquement pendant la lecture en streaming. Pour une radio internet sans métadonnées de
  morceau, le champ « Artiste » reprend le nom de la station elle-même (ex. « Oui FM ») — le même
  nom que celui affiché sur l'écran de l'ampli — plutôt que de rester vide à côté d'une simple
  description technique du flux comme « 63 kbps aac ».
- **Diffuser une notification** — alimente l'action de scène native de Gladys **« Parler sur une
  enceinte »** : choisissez cet ampli dans le menu déroulant des enceintes de cette action, et il
  lira votre texte à voix haute. Nécessite HEOS (voir « Support HEOS » ci-dessous) — il n'existe
  aucun moyen via le Telnet classique de lire une URL audio arbitraire, donc ceci n'apparaît/ne
  fonctionne qu'une fois qu'un identifiant de lecteur HEOS a été trouvé pour cet ampli. Le curseur
  de volume de cette action de scène n'arrive pas jusqu'ici : Gladys ne le transmet pas à ce type
  d'intégration (une limitation du cœur de Gladys). À la place, réglez **Volume des annonces**
  dans la Configuration (0 = volume actuel), et laissez **Rétablir l'ampli après une annonce**
  activé : une fois l'annonce terminée, l'ampli retrouve son volume, son entrée et sa veille
  d'avant (le volume n'est pas touché si quelqu'un l'a changé pendant l'annonce). Un ampli qui
  était en veille y retourne sur l'entrée réseau : son entrée d'avant n'est pas remise d'abord,
  car choisir une entrée HDMI réveille le lecteur branché dessus par HDMI-CEC (qui peut allumer la
  télé) ; un lecteur réveillé plus tard par HDMI-CEC choisit de toute façon sa propre entrée.
  Depuis la veille, l'annonce attend que l'ampli se dise allumé (5 s au plus, puis elle continue
  quand même), patiente (**Délai après l'allumage avant une annonce**, 4 s par défaut, de 0 à 15), puis attend que le volume des annonces soit relu (4 s au plus, renvoyé
  chaque seconde, à un pas près, ou le volume maximum de l'ampli s'il est plus bas) avant de lancer
  le message (au pire depuis la veille : 5 s + 15 s + le changement d'entrée + 4 s, environ 25 s,
  chaque attente est bornée) ; l'action de scène reçoit sa réponse au bout de 3 s au plus pendant que la suite se
  déroule. Éteindre l'ampli pendant ce temps (depuis Gladys ou sa télécommande) arrête l'annonce,
  et rien n'est rétabli ; un volume réglé depuis Gladys pendant ce temps est gardé. Un volume changé
  à la télécommande pendant ces quelques secondes peut encore être remplacé par celui de l'annonce. Ce que HEOS
  jouait avant l'annonce (une radio, une playlist, un flux envoyé par une autre application en UPnP
  ou AirPlay, Lyrion par exemple) ne reprend pas tout seul : cette application doit relancer la
  lecture. Une fois l'annonce finie et si rien d'autre ne joue, la file d'attente HEOS est vidée,
  pour qu'une lecture plus tard ne la répète pas. Il faut pour cela **Rétablir l'ampli après une
  annonce** activé : désactivé, rien ne suit l'annonce, et une lecture plus tard peut la répéter. La fin est vue dès que HEOS s'arrête, ou dès qu'il
  joue autre chose. C'est aussi une des fonctionnalités
  de cette page qui fonctionne sur une enceinte HEOS autonome (Denon Home, HEOS 1/3/5/7, Bar...)
  ajoutée via l'IP manuelle dans la Configuration, et pas seulement sur un vrai ampli-tuner — aux
  côtés de Volume, Muet et Lecture/Pause/Suivant/Précédent (qui ont tous un équivalent HEOS réel,
  voir « Enceintes HEOS » ci-dessous).
  Déclencher cette action de scène plusieurs fois rapidement remplace ce qui est en train d'être
  dit au lieu de s'accumuler derrière — la file d'attente est vidée avant chaque annonce, confirmé
  nécessaire sur du matériel réel (sans ça, une rafale d'annonces se relisait l'une après l'autre
  au lieu que seule la dernière ne compte).
- **Télécommande du menu de configuration** — curseur Haut/Bas/Gauche/Droite, Entrée, Retour,
  Info, Menu et Volume +/- relatif, affichés comme boutons cliquables directement dans la liste
  d'appareils (pas besoin d'une carte de tableau de bord supplémentaire). Pratique pour naviguer
  dans le menu de configuration à l'écran de l'ampli depuis Gladys, sans chercher la télécommande
  physique. Vous ne voulez pas de tous ces boutons sur votre tableau de bord ? Masquez ceux dont
  vous ne vous servez pas comme n'importe quelle autre fonctionnalité d'appareil — rien à
  configurer du côté de cette intégration.

## Enceintes HEOS (Denon Home, HEOS 1/3/5/7...)

Une enceinte HEOS autonome (Denon Home 150/250/350, Denon Home Sound Bar, HEOS 1/3/5/7...)
répond à HEOS (port 1255) mais n'a pas le contrôle Telnet « AVR Control » (port 23 refusé). Pour
les autres modèles « HEOS » (Link, Amp, Drive...), l'absence de Telnet n'est pas vérifiée : s'ils
répondent sur le port 23, ils restent traités comme des amplis.

L'intégration la reconnaît quand trois conditions sont réunies : HEOS trouve un lecteur à son
adresse, le port 23 est refusé, et le modèle que HEOS annonce pour ce lecteur est un modèle
d'enceinte (« Denon Home… », « HEOS… »). Le modèle trouvé par le scan de la Découverte ne décide
que ce que la Découverte propose (une enceinte sans marche/veille, entrée ni mode son) ; un
appareil en marche suit le modèle HEOS. C'est alors immédiat. Sans modèle lisible, l'appareil
reste un ampli : il garde marche/veille, entrées et zones, le Telnet est réessayé au rythme
habituel, et le badge prend le point orange « seul HEOS répond » après trois échecs Telnet. Un
appareil dont le Telnet a répondu une seule fois depuis le démarrage reste un ampli, et un modèle
d'ampli connu (par exemple le Marantz PM7000N) n'est jamais pris pour une enceinte.

Ce que fait alors l'intégration :

- **Volume, Volume +/-, Sourdine, Lecture/Pause/Suivant/Précédent, En cours de lecture et
  « Parler sur une enceinte »** passent par HEOS.
- **Marche/veille, Source, Mode son, menu de configuration, Quick Select et tuner** n'existent pas
  en HEOS : un appareil découvert comme enceinte ne les a pas ; sur une enceinte ajoutée avant
  cette version, relancez un scan dans l'onglet Découverte et cliquez sur **Mettre à jour** pour
  les retirer. D'ici là, ces commandes sont refusées avec un message clair (« not available on a
  HEOS speaker … nothing sent »), sans rien envoyer.
- **Badge** : _local_, sans point orange (ce n'est pas un mode dégradé pour une enceinte) ;
  _injoignable_ dès que HEOS ne répond plus (enceinte débranchée).
- **Logs** : une seule ligne d'information (« … is a HEOS speaker … without AVR Control … ») au
  lieu d'un avertissement Telnet toutes les 10 à 30 secondes. Sur une enceinte déjà mise à jour
  depuis la Découverte, le premier refus du port 23 au démarrage est aussi une ligne
  d'information (`Telnet socket error … ECONNREFUSED`), jamais un avertissement. Le Telnet est
  réessayé toutes les 5 minutes. S'il répond un jour, les commandes d'ampli repartent aussitôt ;
  les fonctions retirées par **Mettre à jour** ne reviennent, elles, qu'après un nouveau scan et
  un nouveau **Mettre à jour**.
- **Adresse** : une enceinte ajoutée par l'IP manuelle (Configuration) est liée à cette IP. Si la
  box lui en donne une nouvelle, ajoutez la nouvelle IP dans la Configuration, lancez la
  Découverte et ajoutez-la de nouveau (ou réservez-lui une IP fixe dans la box). L'ancien appareil
  affiche alors « Impossible de joindre l'enceinte HEOS » jusqu'au redémarrage de l'intégration,
  puis « Impossible de joindre <ancienne IP>:23… Vérifiez que l'ampli est alimenté » : à son
  ancienne adresse plus rien ne répond, on ne peut plus le distinguer d'un ampli éteint.
- **Widgets** : la carte Ampli remplace Allumer/Veille par Lecture/Pause et affiche « Alimentation :
  Non pilotable (HEOS) » ; les cartes Télécommande et Raccourcis ne gardent que ce qui marche
  (Vol −, Vol +, Sourdine ; favoris HEOS), la carte Radio indique qu'il n'y a pas de tuner.
- **Tester la connexion** dit « Enceinte HEOS (modèle) sans contrôle AVR » et ce qui fonctionne.

Vérifié sur une enceinte HEOS simulée (port 23 refusé, HEOS répondant avec le modèle « Denon Home
150 »), pas encore sur une vraie Denon Home.

## Widgets du tableau de bord

Depuis Gladys 5.1, cette intégration ajoute ses propres cartes au tableau de bord : modifiez un
tableau de bord, ajoutez une carte et cherchez « Denon / Marantz AVR ». Chaque carte a un réglage
**Ampli** pour choisir l'appareil (laissé vide : le premier ampli ajouté). Les cartes affichent
et déclenchent ; le curseur de volume et le menu déroulant des entrées restent ceux de la carte
« Appareils » de Gladys.

- **En cours de lecture** — la pochette (ou le logo de la station), le titre, l'artiste ou la
  station, l'album, l'entrée et le mode son, le volume en direct, avec Précédent, Lecture/Pause,
  Suivant et Sourdine. C'est ce que la carte « Musique » de Gladys n'affiche pas : ni titre, ni
  pochette, ni volume pour un ampli. La pochette n'apparaît que si elle pèse moins de 300 Ko
  (limite de Gladys) et que le conteneur de l'intégration peut la télécharger (souvent sur
  Internet).
- **Raccourcis** — quatre boutons en un appui, chacun choisi parmi les entrées (avec vos noms de
  « Renommer/masquer des sources »), les **Quick Select 1 à 5** (Smart Select chez Marantz : entrée,
  volume et mode son mémorisés dans l'ampli) et les **favoris HEOS 1 à 8**. Le raccourci actif est
  coché. Un libellé personnalisé est possible pour chaque bouton.
- **Ampli** — alimentation, entrée, mode son et sourdine d'un coup d'œil, le volume en direct, et
  les boutons Allumer/Veille, Vol −, Vol + et Sourdine. Dans les cartes, un appui sur Vol − ou
  Vol + change le volume de 2 sur un ampli (2 dB, quatre crans de télécommande) et de 5 % sur une
  enceinte HEOS. Des appuis rapprochés s'additionnent à partir du dernier volume
  demandé, même si l'ampli n'a pas encore répondu, et ne partent pas plus vite que l'ampli ne les
  accepte (un envoi toutes les 60 ms au plus, le dernier volume demandé gagne). Ils ne dépassent
  jamais 98, ni le « Volume max » réglé dans l'ampli quand celui-ci l'annonce (`MVMAX`), pour que
  Vol − agisse dès le premier appui. Un ampli qui n'annonce pas son Volume max peut ignorer les
  appuis au-dessus : un Vol − demande alors quelques appuis avant d'agir. Les boutons
  Volume +/- de la liste des appareils gardent un cran de télécommande.
- **Télécommande** — quatre touches au choix (Haut, Bas, Gauche, Droite, OK, Retour, Menu, Info,
  Vol −, Vol +, Sourdine, Allumer, Veille ; les quatre flèches par défaut). Posez-en plusieurs côte
  à côte pour un pavé complet (par exemple une carte « flèches » et une carte « OK / Retour /
  Menu / Info »).
- **Radio** — le tuner FM/AM : fréquence, présélection, bande et mode d'accord, avec
  quatre boutons au choix (Fréq −/+, Présélection −/+, AM/FM, Auto/Manuel, Entrée Tuner). L'ampli
  n'accepte ces commandes que sur l'entrée Tuner : un appui bascule d'abord dessus si besoin. La
  bascule AM/FM n'est documentée par Denon que pour les modèles nord-américains. Réglez son
  paramètre **Afficher** sur **Coupures pub des radios** pour voir à la place ce qui a été appris
  des pubs de la radio web (voir « Coupures pub des radios » plus bas).

## Scènes

Depuis Gladys 5.1, l'éditeur de scènes propose les actions et déclencheurs de cette intégration
(cherchez « Ampli : ») :

- **Ampli : rappeler un Quick Select** — Quick Select 1 à 5 (Smart Select chez Marantz).
- **Ampli : jouer un favori HEOS** — la n-ième entrée des favoris de l'application HEOS (une
  radio, une playlist…), sur la zone configurée, allumée et basculée sur HEOS si besoin.
- **Ampli : jouer depuis Qobuz** — une playlist, un album, le dernier album d'un artiste, un
  artiste (radio ou titres populaires) ou un titre, par son nom, via HEOS ; en remplaçant la
  file, ou à jouer ensuite, ou à la fin ; voir « Qobuz » plus bas.
- **Ampli : jouer depuis un service HEOS** — la même chose depuis TIDAL, Deezer, Amazon Music,
  SoundCloud, Napster, TuneIn, iHeartRadio, Pandora, SiriusXM ou Qobuz, plus une **radio par son
  nom** (TuneIn, iHeartRadio…) ; voir « Qobuz » plus bas, qui vaut pour tous ces services.
- **Lancer une musique sur une enceinte** (action de Gladys 5.3, catégorie Musique) — un média
  choisi dans le catalogue de l'ampli (favoris HEOS, playlists HEOS, services connectés) ; voir « Lecteur de
  musique Gladys » plus bas.
- **Ampli : régler l'ampli** — alimentation, entrée, mode son et volume en une seule action ; un
  champ laissé vide n'est pas modifié. Idéal pour une scène « Film » ou « Musique ».
- **Ampli : lire l'état de l'ampli** — renvoie l'alimentation, le volume, l'entrée (code et nom),
  le mode son, le Quick Select, la lecture, le titre et l'artiste, pour les actions suivantes de la
  scène — par exemple un « Continuer seulement si » sur l'entrée.
- **Ampli : redémarrer HEOS** — redémarre le module HEOS de l'ampli (voir « Redémarrer HEOS »
  plus bas) ; désactivé par défaut, à autoriser dans la Configuration.
- Déclencheur **Ampli : l'entrée a changé** — depuis Gladys, la télécommande ou l'application,
  filtrable sur l'ampli et sur la nouvelle entrée (par exemple : passage sur l'entrée TV →
  baisser les lumières). L'entrée précédente est disponible en variable.
- Déclencheur **Ampli : le morceau a changé** — un nouveau titre sur HEOS ou l'entrée réseau, avec
  titre, artiste, album et entrée en variables.

L'action générique **« Contrôler un appareil »** fonctionne toujours pour Source, Mode sonore et
Index de source. Si elle n'affiche strictement rien pour cet ampli, essayez d'abord un
**rafraîchissement forcé / de vider le cache du navigateur** (cause confirmée une fois : un bundle
front mis en cache), puis relancez un scan **Découverte** et cliquez sur **Mettre à jour** sur
l'appareil.

## Support HEOS

Les amplis Denon/Marantz équipés d'un module HEOS (la plupart des modèles réseau récents) font
tourner HEOS comme un service séparé, à côté du contrôle Telnet classique utilisé pour tout le
reste de cette page. Les sources de streaming comme Qobuz, Spotify Connect, TIDAL ou TuneIn sont
en réalité lues _via_ HEOS — les commandes de transport classiques que cette intégration
utilisait auparavant n'ont strictement aucun effet dessus.

Depuis cette version, les boutons Lecture/Pause/Suivant/Précédent parlent automatiquement à HEOS
quand l'ampli le supporte : rien à configurer, rien à activer. Si HEOS n'est pas joignable (pas
de module HEOS, ou son port réseau bloqué), les boutons basculent automatiquement sur les
commandes classiques, qui continuent de fonctionner pour les sources Net/USB non-HEOS de
l'ampli.

Volume, Volume +/- et Muet fonctionnent dans l'autre sens : les commandes Telnet classiques
restent prioritaires tant que cette connexion est active (c'est le contrôle du volume de la zone
principale, confirmé correct sur un vrai ampli), et ne basculent vers HEOS que si le Telnet n'est
pas joignable du tout — en pratique, une enceinte HEOS autonome sans aucun service « AVR Control ».
Si vos contrôles Volume/Muet ont cessé de répondre après cette mise à jour sur un vrai ampli-tuner,
cela signifierait qu'autre chose ne va pas avec la connexion Telnet (vérifiez les logs de
l'intégration) — ce n'est pas cette bascule qui se déclenche.

Une fois HEOS confirmé pour votre ampli, il devient aussi la source de l'état de lecture et du
titre/artiste « En cours de lecture » — actualisés à la fois quand HEOS pousse un changement et
via une vérification en arrière-plan toutes les 30 secondes, pour que le tableau de bord se
remette à jour tout seul en moins d'une demi-minute même si une notification est manquée (cela
peut arriver si la connexion HEOS se coupe brièvement, un comportement connu de HEOS sur une
connexion inactive).

**Limites** : ceci est implémenté à partir du protocole réseau propre à HEOS (non officiel, mais
largement utilisé), recoupé avec la bibliothèque derrière l'intégration HEOS officielle de Home
Assistant — non testé par le développeur sur une vraie session de streaming HEOS, car cela
nécessite un compte de streaming payant réel. Si les boutons ne font rien chez vous alors que
l'ampli est joignable, merci de le signaler (avec les logs mentionnés plus bas) pour
que ce soit corrigé.

### Redémarrer HEOS

Il arrive que le module HEOS de l'ampli se bloque alors que l'ampli lui-même répond : Qobuz
Connect (ou Spotify Connect, AirPlay) ne trouve plus l'ampli ou n'y lance plus rien, et le remède
est le redémarrage de HEOS que propose l'application HEOS sur le téléphone. Cette intégration le
propose depuis Gladys, par la commande `heos://system/reboot` du protocole HEOS (spécification
HEOS CLI, « HEOS Speaker Reboot ») envoyée sur la connexion HEOS déjà ouverte :

- l'action de scène **Ampli : redémarrer HEOS** ;
- le bouton **Reboot HEOS** de l'appareil (une pression, jamais un interrupteur : une scène
  « tout éteindre » ne doit rien redémarrer). Sur un appareil ajouté avant cette version, relancez
  un scan **Découverte** et cliquez sur **Mettre à jour** pour l'obtenir. Gladys affiche un bouton
  seul sous le nom de l'appareil, avec l'étiquette « Push » : renommez la ligne dans la boîte du
  tableau de bord si besoin.

Comme un redémarrage **coupe la musique et rend HEOS indisponible environ une minute** (45 s
constatées sur un ampli Denon), il est **désactivé par défaut** : cochez **Autoriser le
redémarrage de HEOS** dans la Configuration. Le réglage est relu dans Gladys juste avant chaque
envoi : décoché, l'action et le bouton n'envoient rien et le disent dans les logs (« nothing
sent »). Ce qui se passe ensuite :

- la connexion HEOS se coupe (c'est attendu) ; le badge de l'appareil passe au point orange avec
  « HEOS redémarre » au lieu d'une erreur, et **Tester la connexion** le dit aussi ; la
  reconnexion est tentée toutes les 10 s tant que ce redémarrage est en cours (au lieu du délai
  habituel qui s'allonge de 10 s en 10 s jusqu'à 2 min) et reprend HEOS dès qu'il répond et
  retrouve le lecteur : le badge redevient normal tout seul, même si la zone ou le port ont été
  changés entre-temps. Si HEOS n'est pas retrouvé au bout de 3 minutes, le badge montre l'état
  réel (« seul le Telnet répond », ou injoignable) ;
- le contrôle Denon (port 23 : marche/veille, volume, entrées, modes son, télécommande) continue
  de fonctionner pendant ce temps, sur un ampli ; une enceinte HEOS (Denon Home) est, elle,
  entièrement indisponible le temps du redémarrage ;
- **un seul redémarrage à la fois** par ampli (deux appareils Gladys sur le même ampli, l'un
  découvert, l'autre par IP manuelle, partagent ce compte) : tant qu'un redémarrage est en cours,
  ou moins de 2 minutes après l'envoi du précédent, l'action est refusée sans rien envoyer (le
  message indique combien de temps attendre). Deux déclenchements simultanés (une scène et le
  tableau de bord) n'envoient qu'une commande. Le bouton se déclenche quelle que soit la valeur
  reçue (une scène « Contrôler un appareil » qui le met à 0 redémarre aussi : c'est un bouton
  poussoir, pas un état) ;
- la commande part aussitôt, sans attendre les requêtes HEOS déjà en cours (une navigation Qobuz
  qu'un HEOS bloqué ne répond jamais ne la retient pas), et l'intégration attend sa réponse
  jusqu'à 3 s : HEOS répond `success`, ou coupe la connexion avant d'avoir répondu (ce qui vaut
  pareil). Sans réponse et avec la connexion HEOS toujours ouverte, le redémarrage est « envoyé,
  sans confirmation » (ligne d'avertissement dans les logs) : le badge ne dit pas « redémarre »
  et un nouvel essai est permis après 30 s. Un refus de HEOS (`fail`) fait échouer l'action avec
  son motif et ne compte pas comme un redémarrage.

Ce que cette intégration ne sait pas, faute de l'avoir mesuré sur un vrai ampli : la durée exacte
de la coupure selon le modèle, et si les autres zones de l'ampli qui jouent HEOS sont coupées
aussi (très probablement : c'est tout le module qui redémarre). Le redémarrage ne touche ni les
réglages de l'ampli, ni ses comptes de services, ni le réseau ; ce n'est pas la « réinitialisation
réseau » du menu de l'ampli.

## Qobuz

Depuis 2025 (HEOS 37.1), Qobuz est intégré directement dans l'application HEOS. L'intégration
s'en sert pour lancer de la musique Qobuz depuis Gladys, sans téléphone : au réveil, en rentrant,
au lancement d'une scène « Dîner ».

**Prérequis**, une seule fois :

1. Dans l'application HEOS, ajoutez Qobuz (accueil → Services de musique → les trois points →
   Modifier → Ajouter des services) et connectez votre compte Qobuz.
2. Redémarrez l'intégration : HEOS ne montre un service ajouté qu'à une nouvelle connexion.
3. Dans Gladys, cliquez sur **Services HEOS et Qobuz : vérifier** (écran Configuration), en
   choisissant l'ampli. La réponse liste d'abord **tous les services** que HEOS voit, connectés ou
   non, avec leurs critères de recherche, puis vos playlists Qobuz. Vous pouvez y taper un artiste (par exemple « Céline Dion ») : la
   réponse dit alors aussi quel album serait joué comme « dernier album » et comment l'artiste
   serait joué, sans rien lancer.

**Les actions de scène « Ampli : jouer depuis Qobuz » et « Ampli : jouer depuis un service
HEOS »** (la seconde a un champ **Service** et un type de plus, **Radio** : une station par son nom,
par exemple « FIP » dans TuneIn). Tout ce qui suit vaut pour les deux, et pour tout service qui
sait chercher (TIDAL et Deezer suivent la même forme que Qobuz) :

| Quoi jouer                 | Ce que fait l'action                                                                                              |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Playlist                   | cherche d'abord dans **vos** playlists Qobuz (les vôtres et celles de votre bibliothèque), puis dans le catalogue |
| Album                      | cherche dans le catalogue ; le champ **Artiste** (facultatif) départage deux albums du même nom                   |
| Dernier album d'un artiste | tapez l'artiste ; l'action prend sa dernière sortie (voir plus bas)                                               |
| Artiste                    | sa radio si HEOS en propose une, sinon ses titres populaires, sinon tous ses titres trouvés                       |
| Titre                      | cherche le morceau ; le champ **Artiste** choisit la bonne version                                                |

**File de lecture** : _Remplacer et jouer maintenant_ (par défaut), _Jouer ensuite_ ou _Ajouter à
la fin_. Une radio joue toujours tout de suite (HEOS ne met pas une radio en file).

**Lecture aléatoire** : _Ne pas changer_ (par défaut), _Oui_ ou _Non_.

- Elle s'applique à une playlist, un album ou les titres d'un artiste avec _Remplacer et jouer
  maintenant_. Pour une radio, un titre seul, _Jouer ensuite_ et _Ajouter à la fin_, elle est
  ignorée et le réglage de l'ampli ne change pas.
- Avec _Oui_, le premier titre est aussi au hasard, choisi parmi les 500 premiers de la file. Le
  tout début d'un autre titre peut s'entendre avant. Ce saut n'est pas envoyé si, une fois la
  playlist envoyée à l'ampli, vous mettez en pause, éteignez, changez d'entrée, lancez autre chose
  ou faites une annonce depuis Gladys, ou si l'ampli signale qu'il est passé en veille, a quitté
  l'entrée HEOS, ou s'est arrêté sans reprendre la lecture dans les 10 secondes.
- **L'ampli garde le réglage** : après un _Oui_, ce que vous lancez ensuite (depuis Gladys,
  l'application HEOS…) reste en aléatoire jusqu'à un _Non_ dans une scène, ou jusqu'à ce que vous
  le coupiez dans l'application HEOS.
- La répétition reste comme elle est (réglée sur un seul titre, c'est donc lui qui se répète). Si
  l'ampli ne la donne pas ou refuse le réglage, la musique part quand même, le réglage est essayé
  une seconde fois, et une ligne « shuffle » dans les logs dit pourquoi il a échoué.
- Avec _Oui_ ou _Non_, une pause ou une extinction demandée depuis Gladys pendant la recherche de
  la playlist annule l'action : elle échoue et rien n'est joué. Pendant la première seconde, elle ne
  compte pas : une pause dans le **même bloc** de la scène n'empêche pas la playlist de partir. Une
  pause demandée pendant que HEOS charge la playlist est renvoyée une fois celle-ci chargée.
- L'action renvoie l'état de l'aléatoire à sa fin dans **Lecture aléatoire** : `on`, `off`,
  `failed` (non confirmé) ou `ignored` (ignorée). De deux scènes lancées ensemble, la dernière
  l'emporte et les deux le disent.

Construit d'après la documentation du protocole HEOS, pas encore essayé sur un vrai ampli.

Majuscules, accents et ponctuation sont ignorés, et un nom partiel suffit (« jazz matin » trouve
« Jazz du matin »). La zone configurée est allumée et basculée sur HEOS si besoin. L'action
renvoie aux actions suivantes de la scène le **nom joué**, l'**artiste**, le **type** et la
**méthode** qui l'a trouvé.

**« Dernier album »** : HEOS ne donne aucune date de sortie. L'action prend, dans l'ordre : une
rubrique « dernière sortie » de la page de l'artiste si HEOS en montre une (méthode
`latest_container`) ; l'album le plus récent quand une année figure dans les noms
(`year`) ; sinon le **premier album listé** par HEOS sur la page de l'artiste (`first_listed`,
Qobuz liste une discographie de la plus récente à la plus ancienne) ; à défaut, le premier album
trouvé par une recherche sur le nom de l'artiste (`album_search`, moins sûr). La méthode est
renvoyée par l'action et écrite dans les logs : vérifiez-la avec le bouton de vérification.

**« Artiste »** : la méthode renvoyée dit ce qui a été joué : `artist_radio` (une radio de
l'artiste), `top_tracks` (ses titres populaires), `artist` (sa page, quand HEOS la dit jouable),
`created_station` (une station créée par HEOS, seulement si Qobuz le propose), `searched_tracks`
(tous les titres trouvés par son nom).

Gladys ne voit jamais vos identifiants Qobuz : c'est l'ampli qui parle à Qobuz, avec le compte
connecté dans l'application HEOS. La liste de vos playlists est relue toutes les 5 minutes au
plus.

**Limites** : Qobuz n'est pas dans la documentation du protocole HEOS ; tout a été construit
d'après les autres services et des retours d'utilisateurs, sans ampli montrant Qobuz sous la
main. Les playlists Qobuz que HEOS dit « non jouables » sont mises en file quand même (un défaut
connu de HEOS). Si quelque chose n'est pas trouvé, la réponse du bouton de vérification et les
lignes « Qobuz check » des logs montrent ce que l'ampli renvoie (sans votre nom de compte ni les
images) : merci de les envoyer pour ajuster la recherche. Une session lancée depuis
l'application Qobuz (Qobuz Connect) reste pilotable avec les boutons Lecture/Pause/Suivant/
Précédent, comme avant.

## Lecteur de musique Gladys

Avec Gladys 5.3 ou plus récent, l'ampli est un vrai lecteur de musique dans la boîte **Musique**
du tableau de bord :

- **Lecture en cours** : titre, artiste, album et pochette. Pour un ampli déjà ajouté, relancez
  un scan **Découverte** et cliquez sur **Mettre à jour** : les quatre fonctionnalités Titre,
  Artiste, Album et Pochette apparaissent alors, avec le morceau en cours.
- **Catalogue** : _HEOS Favorites_ (vos favoris HEOS), _HEOS Playlists_, puis **tous les services
  connectés dans l'application HEOS**, dans l'ordre de HEOS : Qobuz, TIDAL, Deezer, Amazon Music,
  SoundCloud, TuneIn, iHeartRadio, Napster, Pandora…, les serveurs de musique du réseau et l'USB
  (_Local Music_), l'historique (_History_) et les entrées (_AUX Input_, une entrée se lance comme
  une radio). Chacun se parcourt comme dans l'application HEOS. Dans Qobuz, **My Playlists** (en
  premier) donne **vos propres playlists**, privées comprises, que HEOS ne montre pas ailleurs :
  _Library > Playlists_ ne contient que les playlists ajoutées à votre bibliothèque. Un service ajouté mais **non
  connecté** n'apparaît pas : le bouton « Services HEOS et Qobuz : vérifier » le liste avec son
  état.
- **Recherche** : artistes, albums, playlists, titres et radios, dans le **service préféré** choisi
  en Configuration (« Service de musique préféré pour la recherche ») : _Automatique_ cherche dans
  Qobuz s'il est connecté, sinon dans tous les services qui savent chercher (TIDAL, Deezer, TuneIn…),
  et chaque résultat dit alors de quel service il vient. Un artiste trouvé propose aussi « Dernier
  album · Latest album », choisi au moment de jouer : une scène qui l'enregistre jouera toujours la
  dernière sortie. Taper « dernier album de Céline Dion » le propose en premier, pour tout service
  qui sait chercher des albums.
- **Lecture** : remplacer, jouer ensuite ou ajouter à la fin ; un artiste se joue comme dans
  l'action « Artiste » ci-dessus. Une radio (favori, TuneIn, radio d'artiste) et une entrée jouent
  toujours tout de suite : HEOS ne les met pas en file.
- **File d'attente** de l'ampli, avec le morceau en cours ; un appui saute à un morceau.

L'action de scène de Gladys **Lancer une musique sur une enceinte** utilise ce catalogue : on y
choisit un média en parcourant ou en cherchant. Gladys n'y propose pas de lecture aléatoire : pour
lancer une playlist en aléatoire, utilisez **Ampli : jouer depuis Qobuz** (ou **depuis un service
HEOS**) avec le nom de la playlist et **Lecture aléatoire** sur _Oui_.

**Spotify** : dans HEOS, Spotify n'est que **Spotify Connect**. Il se lance depuis l'application
Spotify (l'ampli y apparaît comme enceinte), puis Lecture/Pause/Suivant/Précédent et la lecture en
cours marchent depuis Gladys. Il n'a pas de catalogue à parcourir ni à chercher, et n'apparaît donc
pas dans le lecteur.

**10 secondes au plus** : Gladys attend 10 s la réponse d'une commande de musique. L'intégration
s'arrête d'elle-même au bout de 8 s, ne lance alors **rien**, et le dit (« … n'a pas répondu à
temps »). Une recherche s'arrête à 6 s et garde ce qu'elle a déjà trouvé. Sur un service lent
(Qobuz passe par son nuage, plusieurs requêtes à la suite), « dernier album » et « artiste »
peuvent ne pas tenir dans ce délai depuis la boîte Musique : réessayez (les réponses déjà lues
restent en cache 5 minutes), ou utilisez l'action de scène « Ampli : jouer depuis… », qui attend
jusqu'à 60 s. Si l'ampli tarde à confirmer la toute dernière commande (mise en file, lecture), la
musique peut tout de même démarrer après le message.

**Pochettes** : l'image vient de l'adresse donnée par HEOS (le serveur d'images du service, par
exemple celui de Qobuz) ; elle est téléchargée par l'intégration, jamais par votre navigateur. Une
image de plus de 300 Ko, ou qui n'est ni PNG, ni JPEG, ni WebP, est écartée (cadre vide, une ligne
« Artwork left out » dans les logs).

**Limites** : pas de durée ni de position, ni de bouton aléatoire ou répétition pour l'instant ; la
recherche ne couvre pas les serveurs de musique locaux.

## Coupures pub des radios

**Désactivé par défaut.** Pour l'utiliser, activez **Détecter les coupures pub des radios** dans la
configuration, puis relancez une Découverte et cliquez sur **Mettre à jour** sur l'appareil pour
obtenir son interrupteur **Radio ad break**.

Quand une radio joue via HEOS (TuneIn, favori, URL de flux), l'intégration repère ses coupures pub
et allume l'interrupteur **Radio ad break** de l'appareil pendant celles-ci. Par défaut, elle baisse aussi le
volume de 20 crans, sans descendre sous 20, puis le remet quand la musique reprend. Si vous avez touché au volume entre-temps,
c'est votre réglage qui est gardé. Le tout se règle dans la section « Coupures pub des radios » de
la configuration. Pour agir vous-même dans une scène (changer de station, couper le son…), désactivez
la baisse automatique et déclenchez votre scène sur **Radio ad break**. Vous pouvez aussi l'actionner vous-même :
l'allumer veut dire « c'est la pub » (le volume baisse tout de suite, et l'intégration apprend),
l'éteindre termine la coupure et remet le volume.

**Comment ça marche.** Aucune radio n'annonce « c'est la pub » dans son flux. En revanche, beaucoup
indiquent le titre en cours, et parfois sa durée. Quand une chanson se termine sans qu'une autre
suive, la station passe soit de la pub, soit l'animateur qui parle. Les deux se distinguent par
l'heure. Pour chaque station, l'intégration apprend les minutes de l'heure où tombent ses coupures
(longues de 4 à 8 minutes en général ; de 3 min 20 s à 15 min sont acceptées), par exemple :09–:14 et :34–:47 sur OUI FM :

- **dans une de ces fenêtres**, une fin de chanson suivie de ~45 s sans musique est traitée comme une
  coupure. Ce délai laisse passer l'animateur avant le jingle pub ;
- **en dehors**, le volume ne baisse jamais sur un simple silence musical : une chronique, les infos
  ou une interview ne sont pas des pubs. Seul le jingle pub de la station, une fois appris, peut y
  ouvrir une coupure ;
- la coupure se termine quand le titre suivant démarre, avec 10 minutes maximum par sécurité.

Les fenêtres dépendent du jour et de l'heure : la semaine, le samedi et le dimanche ont chacun les
leurs, et une heure où la station ne passe habituellement pas de pub (le soir, la nuit) n'en a
aucune. L'apprentissage est continu : tant que la station est suivie, son historique de diffusion
est relu toutes les heures, et le tout est calculé sur les 2 dernières semaines (chaque jour de la
semaine vu deux fois). Un changement de grille est donc pris en compte en quelques jours. Les
heures sans pub ne s'apprennent que sur les stations qui publient leur historique ; ailleurs,
toutes les heures gardent les fenêtres.

**Le jingle pub.** Chaque station ouvre ses coupures par le même jingle (sur OUI FM, « restez avec
nous pendant la pub »). Pendant l'écoute, l'intégration décode le flux de la station (ffmpeg) et
compare le son des coupures entre elles. Le son qui revient dans la plupart d'entre elles, même
couvert par la voix de l'animateur, devient le jingle de la station. Il reste d'abord en
observation, puis devient actif après 2 détections suivies d'une vraie coupure. Dès lors, le
volume baisse **au jingle**, au lieu d'attendre 45 s, et l'animateur n'est plus coupé. Si une
coupure arrive sans jingle, la règle des fenêtres prend le relais. Il faut
compter quelques heures d'écoute (3 longues coupures), ou allumer 3 fois **Radio ad break** juste
après le jingle. Un jingle qui se met à donner de fausses alertes est oublié et réappris.

**Un jingle qui ne passe plus.** Chaque coupure vue grâce aux titres sert aussi à vérifier les
jingles actifs. Seule compte une coupure que l'intégration a détectée : **Radio ad break** allumé
pour cette fin de titre, par la fenêtre de pub, le jingle de début ou un appui. Un long temps de
parole de l'animateur, sans coupure, ne compte pas.

- Le jingle de début doit passer entre la fin du titre et 90 s après.
- Le jingle de fin doit passer dans les 150 s (2 min 30) avant le titre suivant. C'est aussi le délai
  qui confirme ses détections : l'animateur peut parler après les pubs.
- Une marge de 10 s s'ajoute de chaque côté. Elle couvre le décalage entre l'ampli et le flux
  décodé quand ce flux est en Icecast (environ 2 s). Un flux HLS a plus d'avance (environ 30 s).

Sinon, c'est un **manqué**. Une coupure dont le son n'a pas été entendu en entier (écoute commencée
en cours de route, flux coupé) ne compte pas. L'intégration garde le résultat des 10 dernières
coupures. Le journal note chaque manqué avec la meilleure ressemblance vue.

- **Attente de secours.** Avec un jingle de début fiable, une coupure sans jingle est prise 90 s
  après la fin du titre, au lieu de 45 s : on laisse au jingle le temps de passer. Fiable veut dire
  reconnu dans au moins 80 % des coupures, sur 5 coupures au moins. Sinon, l'attente reste celle
  apprise pour l'animateur (45 s, ou celle de l'heure), comme sans jingle. Un jingle qui vient
  d'être activé n'est donc pas encore fiable. Ses détections baissent quand même le volume.
- **Retour en observation.** Un jingle actif manqué dans plus de la moitié de ses 6 dernières
  coupures repasse en observation. Il garde son son, mais ses détections ne servent plus : celles
  du jingle de début ne baissent plus le volume, celles du jingle de fin ne le remettent plus. Le
  volume revient alors au titre suivant. Le jingle doit à nouveau être confirmé 2 fois. Si les
  coupures suivantes partagent un autre son, celui-ci le remplace.

**D'où viennent les titres :**

- **Métadonnées HEOS** : pour toute station qui en fournit (ex. Radio Paradise via TuneIn). La durée
  des titres est retrouvée sur Deezer.
- **Flux dédié** : pour les stations dont le flux n'en contient aucune. C'est le cas d'**OUI FM**,
  suivie via le flux temps réel de son propre site (titre, artiste et durée exacte). Le titre
  s'affiche alors aussi dans « Now playing », au lieu du simple nom de la station. Les fenêtres pub sont
  apprises dès la première écoute à partir des ~3 jours d'historique publiés par le site (de même
  pour Voltage, Alouette, Hit West et les autres stations de la plateforme Les Indés Radios).
- **Rien du tout** (ex. certaines stations TuneIn) : allumez **Radio ad break** quand
  la pub commence, éteignez-le quand elle se termine. Après quelques coupures signalées,
  l'intégration connaît l'horaire de la station et baisse le volume toute seule à ces moments-là.
  C'est moins précis qu'avec des titres, faute de savoir quand la musique s'arrête vraiment.
  Allumez-le juste après le jingle de début, éteignez-le juste après celui de fin : l'intégration apprend
  les deux (ils peuvent être différents). Faute de titres pour les vérifier, un jingle repéré
  n'est validé que s'il tombe dans une fenêtre pub de la station, ou si vous allumez l'interrupteur juste après ;
  pour celui de fin, s'il tombe pendant une coupure.

Sur une station avec titres, allumer **Radio ad break** sert aussi à affiner le délai : faites-le au moment du
jingle pub, et l'intégration apprend le jingle lui-même et combien de temps l'animateur parle avant
les pubs, heure par heure. Exemple : le matin sur OUI FM, il n'y a pas d'animateur et la pub suit directement
la chanson. Deux fois à ces heures-là suffisent pour que la baisse y soit immédiate.

**Limite connue** : la fin de coupure n'est connue qu'au démarrage du titre suivant. Si l'animateur
reprend la parole après les pubs, il reste à volume réduit jusqu'à la chanson.

**Allumer la radio pendant la pub :**

- **avec flux de la station** (OUI FM…) : repéré en quelques secondes — le flux donne le dernier
  titre et son début, l'intégration sait donc qu'il s'est terminé sans titre suivant, dans une
  fenêtre de pub ;
- **sans aucun titre** : dans une des fenêtres de pub de la station, la coupure démarre tout de
  suite, pour ce qu'il reste de sa durée habituelle (comptée depuis l'ouverture de la fenêtre),
  sauf s'il reste moins de 30 s. Pareil après une pause reprise pendant la coupure ; une fois
  arrêtée à la main, cette fenêtre-là n'est plus reprise ;
- **avec titres HEOS** : pas repéré — le début du premier titre vu est inconnu, donc sa fin aussi,
  et baisser le volume au hasard le ferait aussi sur de la musique. L'intégration se recale au
  titre suivant ; allumez **Radio ad break** entre-temps si besoin.

**Votre volume revient toujours.** Une coupure ne dure jamais plus de 10 minutes. Si l'intégration
s'arrête ou redémarre pendant une coupure (mise à jour, changement de configuration), le volume est
remis en partant. Si la connexion à l'ampli tombe, il est remis dès que HEOS répond à nouveau
(abandon au bout d'une heure, ou si le volume a été changé entre-temps). Une annonce « Parler sur
une enceinte » pendant une coupure la termine d'abord : l'annonce passe à votre volume normal, qui
revient ensuite.

**Ce qui a été appris.** Ajoutez au tableau de bord un widget **Radio** réglé sur **Afficher :
Coupures pub des radios**. Il montre la station en cours (sinon la dernière écoutée) :

- si une pub est en cours, ou l'heure de la prochaine fenêtre de pub (`Prochaine pub 14:34–14:47`) ;
- les pubs entendues sur les 14 derniers jours, leur durée type, celles du jour ;
- chaque jingle : _actif_ (avec le nombre de coupures récentes où il a été reconnu, par exemple
  « reconnu dans 3 des 10 dernières coupures »), _en observation_, ou pas encore appris. Le détail
  dit si l'attente de 90 s sert ou non, et quand un jingle est repassé en observation ;
- d'où viennent les changements de titre, combien de temps l'animateur parle en général avant la
  pub, le volume baissé en ce moment ;
- une carte par type de jour (semaine, samedi, dimanche) : les heures avec pub et leurs fenêtres
  (`6h–21h · :09–:14, :34–:47`) ; ouvrez-la pour le détail heure par heure, avec les pubs
  entendues à chaque heure ;
- les dernières pubs (date, heure, durée, comment elles ont été repérées) et le détail de chaque
  jingle (où il se place, quand il a été appris) ;
- un bouton **C'est la pub !** / **Fin de la pub**, équivalent à l'interrupteur **Radio ad break**.

**Le planning habituel en graphique.** L'appareil a aussi une fonctionnalité **Radio ad window** :
1 tant que la station (en cours, sinon la dernière écoutée) est dans une de ses fenêtres de pub
habituelles, 0 en dehors — le planning appris, à la minute près. Ajoutez le widget **Graphique**
de Gladys, type **Binaire**, avec **Radio ad window** et **Radio ad break** (les vraies coupures) :
sur 24 heures ou une semaine, les bandes montrent quand la pub passe d'habitude et quand elle est
vraiment passée. Le graphique ne dessine que le passé ; la prochaine fenêtre est dans le widget
Radio. Comme l'interrupteur, il faut avoir mis à jour l'appareil depuis la Découverte, et la
détection activée.

Le bouton **Bilan des coupures pub** de l'écran Configuration résume de la même façon, en texte,
toutes les stations apprises. Les heures sont affichées, et apprises, dans le **Fuseau horaire**
de la configuration (Europe/Paris par défaut) : Gladys fait tourner les intégrations en UTC.

**Ce que ça consomme**, uniquement pendant qu'une radio joue avec la détection activée :

- des requêtes internet vers TuneIn (une fois par station), Deezer (durée des titres) et, pour les
  stations comme OUI FM, leur site (flux des titres en direct, historique relu chaque heure) ;
- avec **Reconnaître les jingles pub** : le flux radio est téléchargé une seconde fois et décodé
  (environ 30 à 90 Mo par heure selon la qualité de la station), et après chaque coupure quelques
  secondes de calcul, hors du fil principal de l'intégration. Désactivez-le pour économiser la
  bande passante : les coupures ne sont alors repérées que par la règle des fenêtres.

Désactivée, la détection ne consomme rien ; seul le titre des stations dont le flux n'en contient
aucun (OUI FM…) reste lu sur leur site pendant l'écoute. Ce qui est appris est gardé dans le
dossier de données de l'intégration (`/data/ad-breaks.json`, `/data/ad-jingles/`).

## Prérequis

- **Gladys 5.3.0 ou plus récent** (lecteur de musique ; widgets et actions/déclencheurs de
  scène propres à l'intégration). Sur une version plus ancienne, Gladys garde la dernière
  version de l'intégration qui la supporte (1.2.3).
- Un ampli-tuner Denon ou Marantz avec une connexion réseau (Ethernet/Wi-Fi).
- La **veille réseau** (parfois appelée veille « ECO ») activée dans le menu de configuration de
  l'ampli. Sans cela, l'ampli disparaît complètement du réseau une fois éteint et Gladys ne peut
  plus le joindre (y compris pour le rallumer).
- Gladys et l'ampli sur le même réseau local/VLAN, avec le multicast autorisé entre eux
  (nécessaire pour la découverte automatique, voir ci-dessous).

## Configuration

1. Ouvrez l'onglet **Découverte** de l'intégration et lancez un scan. Les amplis Denon/Marantz
   répondent automatiquement (SSDP/UPnP) — aucune IP à saisir, aucun compte. L'ampli devrait
   apparaître avec son vrai nom et son modèle.
2. Ajoutez l'appareil découvert. Gladys maintient ensuite une connexion persistante avec lui. Si
   l'ampli change ensuite d'adresse IP (DHCP), relancez un scan Découverte et cliquez sur **Mettre
   à jour** sur l'appareil : la connexion bascule aussitôt sur la nouvelle adresse, sans
   redémarrage.
3. **Si rien n'est trouvé** : votre réseau bloque probablement le multicast entre segments
   (VLAN, plusieurs cartes réseau sur l'hôte Gladys, certains Wi-Fi maillés...). Ouvrez l'onglet
   **Configuration** de l'intégration et renseignez manuellement l'adresse IP de l'ampli,
   enregistrez, puis relancez un scan : il apparaîtra comme entrée de secours. Plusieurs amplis
   que le scan ne trouve pas (par exemple sur des réseaux différents) ? Séparez leurs adresses
   par des virgules, ex. `192.168.1.50, 192.168.2.50` — chacune devient sa propre entrée de
   secours. Une IP fixe ou une réservation DHCP pour chaque ampli est alors recommandée, car
   l'entrée manuelle ne suit pas automatiquement les changements d'IP.
4. Trois actions sont disponibles depuis l'écran de configuration pour chaque ampli ajouté :
   - **Tester la connexion** — interroge l'ampli et rapporte son état actuel (alimentation,
     volume, muet, source avec son index — voir « Index de source » ci-dessus —, mode sonore).
   - **Sélectionner l'entrée** — choisissez une entrée dans la liste standard des codes source
     Denon/Marantz et basculez dessus.
   - **Services HEOS et Qobuz : vérifier** — les services que HEOS voit (état, recherche) et ce qu'il
     montre de Qobuz sur cet ampli, voir
     « Qobuz » plus haut.
5. **Renommer ou masquer des sources dans le menu déroulant** (onglet Configuration, avancé) :
   le menu montre des codes génériques comme `SAT/CBL` ou `GAME`, pas ce qui est réellement
   branché. Renseignez des paires `CODE=Label` séparées par des virgules pour les renommer — ex.
   `SAT/CBL=Chromecast` si c'est ce qui est branché sur cette entrée — ou `CODE=` (rien après le
   `=`) pour retirer une entrée que vous n'utilisez jamais, ex. `SAT/CBL=Chromecast, GAME=`. Une
   fois enregistré, relancez un scan Découverte et cliquez sur **Mettre à jour** sur l'appareil —
   les choix du menu font partie de la structure de l'appareil, ils ne se rafraîchissent pas
   automatiquement avec la configuration.
6. **Zone** (onglet Configuration) : la zone d'un ampli multizone que Gladys pilote — **Zone
   principale** par défaut, ce qui convient dans la quasi-totalité des cas. Alimentation, volume
   (et Volume +/-), muet, source (et Index de source, Sélectionner l'entrée) visent uniquement
   cette zone, et seul l'état de cette zone est affiché sur le tableau de bord. Une annonce
   **« Parler sur une enceinte »** allume d'abord cette zone et la bascule sur l'entrée
   réseau/HEOS (`NET`), pour qu'elle y soit toujours jouée — jamais sur la zone que HEOS a utilisée
   en dernier. Choisissez **Zone 2**/**Zone 3** seulement pour piloter cette zone à la place (le
   mode sonore et les touches du menu de configuration agissent toujours sur la zone principale,
   la seule à avoir un menu à l'écran). Le changement s'applique immédiatement, inutile de
   rajouter l'appareil.
7. **Annonces** (onglet Configuration) : **Volume des annonces** (0 = garder le volume actuel),
   **Délai après l'allumage avant une annonce (secondes)** (de 0 à 15, 4 par défaut : à augmenter
   si le début d'un message depuis la veille est coupé, certains amplis se déclarant allumés avant
   que leur sortie audio soit prête ; une valeur hors bornes ou illisible garde le défaut) et
   **Rétablir l'ampli après une annonce** pour l'action « Parler sur une enceinte » — voir
   « Diffuser une notification » plus haut.
   **Autoriser le redémarrage de HEOS** (onglet Configuration, décoché par défaut) : nécessaire à
   l'action de scène « Ampli : redémarrer HEOS » et au bouton « Reboot HEOS » de l'appareil, qui
   n'envoient rien sans lui — voir « Redémarrer HEOS » plus haut.
   **Lecteur de musique** (onglet Configuration) : **Service de musique préféré pour la recherche**
   (Automatique par défaut : Qobuz s'il est connecté, sinon tous les services) — voir « Lecteur de
   musique Gladys » plus haut.
8. **Coupures pub des radios** (onglet Configuration) : désactivé par défaut, voir « Coupures pub
   des radios » plus haut — puis **Mettre à jour** l'appareil depuis la Découverte pour obtenir son
   interrupteur **Radio ad break**. **Fuseau horaire** : celui des heures de pub (nom IANA,
   Europe/Paris par défaut). **Bilan des coupures pub** : ce qui a été appris de chaque station.

## Dépannage

- **« L'action a échoué » après plusieurs appuis rapides sur un widget, puis plus aucun bouton ne
  répond pendant un moment** : c'est une limite de Gladys, pas de l'ampli. Gladys accepte au plus
  30 appuis de widget par minute pour une intégration, et recharge le contenu du widget après
  chaque appui (30 rechargements par minute au plus). Au-delà, tous les boutons des widgets de
  cette intégration sont refusés jusqu'à la fin de la minute en cours (60 s au plus), puis tout
  revient seul. Les rechargements que l'intégration demande elle-même comptent aussi : depuis la
  1.2.1, une carte n'est rechargée que pour l'appareil qu'elle montre, une fois par rafale de
  changements, donc une enceinte qui joue de la musique n'use plus les appuis de la carte de
  l'ampli. Depuis cette version un appui sur Vol −/+ fait 2 dB au lieu de 0,5 dB, donc
  quatre fois moins d'appuis pour le même réglage ; pour un grand changement, préférez le curseur
  de volume de la carte « Appareils » de Gladys : un seul réglage au lieu de plusieurs appuis.

- **Le badge de l'appareil** (liste des appareils) dit l'état de chaque ampli : _local_ = joignable ;
  _injoignable_ = ni le contrôle Telnet ni HEOS ne répondent (ampli débranché, veille réseau
  désactivée, mauvaise IP) ; un **point orange** signale un fonctionnement dégradé, avec la raison
  au survol — HEOS ne connaît aucun lecteur à l'IP de l'ampli (« Parler sur une enceinte » ne
  fonctionnera pas), ou seul HEOS répond sur un ampli (port 23 fermé ou pris par un autre
  contrôleur, depuis au moins trois essais ; une enceinte HEOS reconnue n'a pas de point orange,
  voir « Enceintes HEOS »), ou l'ampli n'a pas renvoyé son état d'alimentation dans les 5 s après une commande
  marche/arrêt, même redemandé au bout de 2 s (la commande est citée ; le point disparaît dès que
  l'ampli renvoie son état).
- **Marche/arrêt sans effet** : cherchez dans les logs `power on (device command) -> sent ...`.
  `ZMON`/`ZMOFF` sur un ampli stéréo veut dire qu'il n'a pas été reconnu comme ampli sans zones :
  envoyez les lignes qui suivent `connected (main zone)` et celles qui contiennent `DeviceZones` ou
  `power mode`, et ce qu'affiche `http://<ip>/goform/Deviceinfo.xml` (ou le port 8080) (ou lancez
  `node scripts/debug-telnet.js <ip>` et tapez `ZM?` puis `PW?`). « Tester la connexion » indique
  aussi les commandes d'alimentation utilisées.

- **Ampli remplacé par un autre à la même adresse IP** (par exemple un ampli home-cinéma par un
  ampli stéréo) : supprimez l'appareil dans Gladys et ajoutez-le de nouveau depuis l'onglet
  Découverte. Le choix « ampli à zones » retenu pour l'ancien ne passe pas au nouveau.
- **Le scan ne trouve rien** : vérifiez que Gladys et l'ampli sont sur le même segment réseau et
  que le multicast/UPnP n'est pas filtré par votre routeur ou vos switchs, puis utilisez l'IP
  manuelle de secours (voir ci-dessus).
- **Détecté mais les commandes ne s'appliquent pas / pas de retour d'état** : vérifiez que le
  Telnet (port 23) n'est pas désactivé ou bloqué par un pare-feu sur l'interface réseau de
  l'ampli, et qu'aucun autre contrôleur n'accapare la session Telnet au point d'en bloquer de
  nouvelles (rare, mais certains modèles limitent le nombre de clients Telnet simultanés).
- **Ampli injoignable une fois éteint** : activez la veille réseau / veille ECO dans le menu de
  configuration de l'ampli (voir Prérequis).
- L'intégration journalise tout ce qu'elle fait : consultez les logs de l'intégration depuis
  l'interface Gladys (ou `docker logs` sur l'hôte). Notez que Gladys lui-même n'offre aucun moyen
  de régler `LOG_LEVEL=debug` sur le conteneur d'une intégration installée (ce n'est ni une des
  variables d'environnement fixes que Gladys définit, ni un champ de configuration) — ce réglage
  ne s'applique que si vous lancez cette intégration vous-même en dehors de Gladys (voir « Run it
  locally » dans le README développeur). Toute ligne de log réellement utile pour le dépannage
  (une connexion à l'ampli, un identifiant de lecteur HEOS trouvé, un flux « Parler sur une
  enceinte » accepté ou rejeté...) est volontairement journalisée au niveau `info` ou plus pour
  cette raison précise, afin qu'elle s'affiche sans `debug` ; seul le détail très verbeux ligne par
  ligne du protocole Telnet est réservé à `debug` et donc hors de portée depuis une installation
  Gladys classique.
- **Mode sonore, boutons de lecture ou lecture en cours ne fonctionnent pas comme attendu** : ces
  fonctions reposent sur des parties du protocole qui varient plus d'un modèle/firmware à l'autre
  que alimentation/volume/muet/source. Comparez ce que votre télécommande envoie réellement avec
  ce que cette intégration attend — le détail ligne par ligne nécessaire pour ça n'existe qu'en
  `debug` (voir ci-dessus), donc utilisez directement
  [`scripts/debug-telnet.js`](../scripts/debug-telnet.js)/
  [`scripts/debug-heos.js`](../scripts/debug-heos.js) contre l'ampli plutôt que les logs du
  conteneur.
- **Les boutons de lecture ne font toujours rien sur Qobuz/Spotify Connect/TIDAL** : vérifiez les
  logs à la recherche d'une ligne mentionnant « HEOS player id ... matched » peu
  après la connexion de l'ampli — si elle n'y est pas, le service HEOS CLI de cet ampli (port 1255) n'était pas joignable (pare-feu, modèle plus ancien sans HEOS, ou HEOS pas encore prêt)
  et l'intégration est repassée silencieusement sur les commandes classiques, qui n'atteignent
  pas les sources gérées par HEOS.
- **« Parler sur une enceinte » n'apparaît pas du tout dans la liste des enceintes** : l'appareil a
  probablement été créé avant l'arrivée de cette fonctionnalité — ouvrez l'onglet Découverte de
  cette intégration, lancez un scan, et cliquez sur **Mettre à jour** sur l'appareil (voir
  « Re-publishing a device » dans la section Découverte).
- **La scène s'exécute sans erreur, mais rien ne sort de l'ampli Denon** : c'est normal côté
  Gladys même en cas d'échec — une scène journalise une action en échec et se signale comme
  exécutée quand même, sans jamais remonter d'erreur visible pour cette action précise. Vérifiez,
  dans l'ordre :
  1. Lancez **Tester la connexion** depuis l'écran Configuration de cette intégration : sa réponse
     se termine maintenant par une ligne du type « HEOS : identifiant lecteur 12345 trouvé » ou
     « HEOS : non connecté »/« aucun identifiant lecteur trouvé ». Tout ce qui n'est pas
     « identifiant lecteur ... trouvé » signifie que le problème vient de HEOS lui-même — mêmes
     causes que pour les boutons de lecture ci-dessus (port 1255 bloqué par un pare-feu, modèle
     plus ancien sans HEOS, ou HEOS pas encore prêt après un redémarrage).
  2. Si HEOS est connecté mais qu'**aucun identifiant lecteur n'est trouvé**, regardez dans les
     logs la ligne qui liste les IP vues par HEOS (« HEOS reports: ... ») — un ampli
     avec plusieurs interfaces réseau (Ethernet + Wi-Fi) peut annoncer à HEOS une adresse
     différente de celle utilisée par cette intégration, ce qui empêche la correspondance
     définitivement.
  3. Si un identifiant lecteur **est** trouvé, regardez dans les logs le résultat du
     flux lui-même : une ligne indiquant que HEOS a _rejeté_ le flux (avec un code d'erreur/texte
     venant de l'ampli) signifie que l'URL de synthèse vocale n'était pas lisible du point de vue
     de l'ampli (injoignable depuis le réseau de l'ampli, format non supporté...). Une ligne
     indiquant que HEOS l'a _acceptée_ alors que vous n'entendez toujours rien ne devrait plus se
     produire (confirmé et corrigé sur du matériel réel : une version précédente encodait l'URL du
     flux, ce que certains amplis acceptent sans broncher — succès annoncé, un « Url Stream »
     générique apparaît même comme piste en cours — sans jamais réellement la récupérer, donc rien
     ne joue quels que soient l'entrée, l'alimentation, le volume ou l'état muet ; voir la section
     « Speak on a speaker » du README développeur pour la cause exacte). Si ça se reproduit avec
     une installation à jour, merci de le signaler.

Denon et Marantz et leurs logos sont des marques de Harman International Industries, Incorporated. Cette intégration est non officielle, sans lien avec Harman International Industries, Incorporated ni approuvée par Harman International Industries, Incorporated.
