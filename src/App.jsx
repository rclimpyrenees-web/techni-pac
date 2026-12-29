import React, { useState, useRef, useEffect, useLayoutEffect } from "react";
import { createPortal } from "react-dom";
import { useSyncedCollection, useSyncedSettings, useEtatEnvois, relancerEnvois, effacerRefusEnvois } from "./useSyncedCollection.js";
import { supabase } from "./supabaseClient.js";
import { BLANK_CONTRACT_PDF_BASE64, BLANK_CONTRACT_AIR_EAU_PDF_BASE64, BLANK_CONTRACT_B2B_PDF_BASE64, BLANK_CONTRACT_AIR_EAU_B2B_PDF_BASE64 } from "./contractTemplate.js";
import { pennylaneCreateInvoice, pennylaneUpdateInvoice, pennylaneCheckStatus, pennylaneFindOrCreateCustomer } from "./pennylane.js";

/* ---------- Modèles de checklist par défaut (modifiables librement dans chaque rapport) ---------- */

const DEFAULT_MES_CHECKLIST = [
  { id: "mes1", label: "Tirage au vide effectué" },
  { id: "mes2", label: "Charge en fluide frigorigène contrôlée" },
  { id: "mes3", label: "Test d'étanchéité réalisé" },
  { id: "mes4", label: "Paramétrage régulation effectué" },
  { id: "mes5", label: "Essai de fonctionnement (froid / chaud)" },
  { id: "mes6", label: "Explication du fonctionnement au client" },
];

const DEFAULT_ENTRETIEN_CHECKLIST = [
  { id: "ent1", label: "Filtres nettoyés" },
  { id: "ent2", label: "Pression contrôlée" },
  { id: "ent3", label: "Contrôle étanchéité" },
  { id: "ent4", label: "Évacuation des condensats" },
  { id: "ent5", label: "Batterie extérieure nettoyée" },
];

/* ---------- Paramètres généraux (technicien + entreprise) ---------- */

// Médiateur de la consommation par défaut (modifiable dans les Paramètres).
const MEDIATEUR_DEFAUT = {
  nom: "BATIRMEDIATION",
  coordonnees: "22 Corniche du Soleil 83430 Saint-Mandrier-sur-Mer",
};


// Code TVA Pennylane : 5,5 % s'écrit « FR_55 ». Les anciennes versions
// enregistraient « FR_055 », que Pennylane refuse.
const codeTvaPennylane = (c) => (c === "FR_055" ? "FR_55" : c);

const defaultSettings = {
  technicien: { nom: "" },
  entreprise: { nom: "", formeJuridique: "", adresse: "", codePostalVille: "", telephone: "", email: "", siret: "", attestationCapacite: "", mediateurNom: MEDIATEUR_DEFAUT.nom, mediateurCoordonnees: MEDIATEUR_DEFAUT.coordonnees, logo: "", clausePied: "" },
  pennylane: { active: false, tvaParDefaut: "FR_200" },
  tableaux: [
    {
      id: "tpl1",
      nom: "Relevés frigorifiques",
      rows: [
        ["Grandeur", "Valeur"],
        ["Pression BP", ""],
        ["Pression HP", ""],
        ["Température départ", ""],
        ["Température retour", ""],
        ["Intensité", ""],
      ],
    },
  ],
  checklists: [
    {
      id: "cktpl1",
      nom: "Entretien standard",
      type: "entretien",
      items: [
        { label: "Filtres nettoyés" },
        { label: "Pression contrôlée" },
        { label: "Contrôle étanchéité" },
        { label: "Évacuation des condensats" },
        { label: "Batterie extérieure nettoyée" },
      ],
    },
    {
      id: "cktpl2",
      nom: "Mise en service standard",
      type: "mise_en_service",
      items: [
        { label: "Tirage au vide effectué" },
        { label: "Charge en fluide frigorigène contrôlée" },
        { label: "Test d'étanchéité réalisé" },
        { label: "Paramétrage régulation effectué" },
        { label: "Essai de fonctionnement (froid / chaud)" },
        { label: "Explication du fonctionnement au client" },
      ],
    },
  ],
};


/* ---------- Données d'exemple ---------- */

const initialClients = [];

const installTypes = [
  "Néant",
  "Climatiseur split",
  "Climatisation gainable",
  "PAC air/eau",
  "PAC air/air",
  "Chauffe-eau thermodynamique",
];

/* ---------- Contrats de maintenance ----------
   Le contrat est construit dans l'application à partir de la fiche client :
   le matériel, l'adresse et les coordonnées sont repris automatiquement, le
   montant reste saisi à la main, et la signature se fait à l'écran.
   Les articles reprennent mot pour mot les modèles validés (version
   particulier et version B2B, pour la PAC air/air et la PAC air/eau). */

const TYPES_CONTRAT = [
  {
    id: "air_air",
    label: "Pompe à chaleur air/air",
    machines: ["PAC air/air", "Climatiseur split", "Climatisation gainable"],
    puissance: "Puissance frigorifique nominale",
    interieurLabel: "Unité intérieure",
    compteLabel: "Nombre d'unités intérieures",
  },
  {
    id: "air_eau",
    label: "Pompe à chaleur air/eau",
    machines: ["PAC air/eau", "Chauffe-eau thermodynamique"],
    puissance: "Puissance thermique nominale",
    interieurLabel: "Module hydraulique",
    compteLabel: "",
  },
];

// Taux de TVA applicables aux travaux d'entretien chez le particulier.
const TAUX_TVA = [
  { valeur: "20", libelle: "20 %" },
  { valeur: "10", libelle: "10 %" },
  { valeur: "5.5", libelle: "5,5 %" },
];

const MOIS_LISIBLES = ["", "janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];

// Déduit le type de contrat le plus probable à partir du matériel de la fiche.
function typeContratSuggere(machines) {
  const types = (machines || []).map((m) => m.type);
  const trouve = TYPES_CONTRAT.find((t) => types.some((x) => t.machines.includes(x)));
  return (trouve || TYPES_CONTRAT[0]).id;
}

const CONTRAT_OBJET = {
  air_air:
    "Le présent contrat a pour objet de définir les conditions dans lesquelles le Prestataire assure l'entretien périodique et le suivi de l'installation de pompe à chaleur air/air désignée ci-après, appartenant au Client ou dont il a la jouissance.",
  air_eau:
    "Le présent contrat a pour objet de définir les conditions dans lesquelles le Prestataire assure l'entretien périodique et le suivi de l'installation de pompe à chaleur air/eau désignée ci-après, appartenant au Client ou dont il a la jouissance.",
};

const CONTRAT_PRESTATIONS = {
  air_air: [
    "Contrôle visuel de l'état général des unités intérieures et extérieures.",
    "Nettoyage ou remplacement des filtres des unités intérieures.",
    "Nettoyage de l'échangeur et de la turbine si nécessaire.",
    "Contrôle de l'étanchéité du circuit frigorifique et détection de fuites éventuelles, conformément à la réglementation sur les fluides frigorigènes fluorés (règlement (UE) n° 517/2014 dit « F-Gas »).",
    "Vérification des pressions, températures et intensités de fonctionnement.",
    "Contrôle des organes de sécurité et des raccordements électriques.",
    "Vérification de l'écoulement des condensats.",
    "Mise à jour de la fiche d'intervention et, le cas échéant, du carnet d'entretien de l'installation.",
    "Conseils d'utilisation et d'optimisation énergétique.",
  ],
  air_eau: [
    "Nettoyage général du groupe extérieur et du module hydraulique.",
    "Nettoyage ou remplacement des filtres du circuit hydraulique.",
    "Contrôle et reprise de la pression du vase d'expansion du circuit de chauffage.",
    "Contrôle de l'étanchéité du circuit frigorifique et détection de fuites éventuelles, conformément à la réglementation sur les fluides frigorigènes fluorés (règlement (UE) n° 517/2014 dit « F-Gas »).",
    "Vérification de l'ensemble des valeurs de fonctionnement du circuit frigorifique (pressions, températures), vérification des températures du circuit hydraulique.",
    "Contrôle des organes de sécurité, du groupe de sécurité et des raccordements électriques.",
    "Contrôle du ballon d'eau chaude sanitaire associé, le cas échéant (anode, entartrage).",
    "Vérification du bon fonctionnement des émetteurs de chauffage (radiateurs, plancher chauffant…).",
    "Mise à jour de la fiche d'intervention et, le cas échéant, du carnet d'entretien de l'installation.",
    "Conseils d'utilisation et d'optimisation énergétique.",
  ],
};

const CONTRAT_MENTION_REGLEMENTAIRE = {
  air_air:
    "Pour les installations dont la puissance frigorifique nominale est supérieure à 4 kW et assurant une fonction de rafraîchissement, une visite annuelle au moins répond à l'obligation d'entretien prévue aux articles R. 224-41-13 à R. 224-41-22 du Code de l'environnement (décret n° 2009-649 et arrêté du 15 septembre 2009 modifiés). Le Prestataire remet au Client, à l'issue de chaque visite, une attestation d'entretien reprenant les éléments requis par la réglementation.",
  air_eau:
    "Si l'installation assure également une fonction de rafraîchissement actif avec une puissance frigorifique nominale supérieure à 4 kW, une visite annuelle au moins répond à l'obligation d'entretien prévue aux articles R. 224-41-13 à R. 224-41-22 du Code de l'environnement (décret n° 2009-649 et arrêté du 15 septembre 2009 modifiés). Pour les installations assurant uniquement une fonction de chauffage, cette visite annuelle est réalisée conformément aux préconisations du fabricant et aux conditions de garantie. Le Prestataire remet au Client, à l'issue de chaque visite, une attestation d'entretien.",
};

const CONTRAT_OBLIGATIONS_PRESTATAIRE = [
  "Réaliser les prestations avec soin, selon les règles de l'art et la réglementation applicable.",
  "Prendre en charge les interventions de diagnostic de panne dans le cadre du présent contrat, sans frais supplémentaire de déplacement ou de main-d'œuvre pour le diagnostic lui-même.",
  "Employer un personnel qualifié, titulaire des attestations de capacité requises pour la manipulation des fluides frigorigènes.",
  "Informer le Client de toute anomalie constatée et, le cas échéant, établir un devis pour les réparations non comprises dans le présent contrat.",
  "Assurer la traçabilité des interventions et des quantités de fluide frigorigène ajoutées ou récupérées.",
  "Souscrire une assurance responsabilité civile professionnelle couvrant les activités concernées.",
];

const CONTRAT_OBLIGATIONS_CLIENT = {
  b2c: [
    "Permettre l'accès à l'installation aux dates convenues pour la réalisation des visites d'entretien. En cas d'absence non signalée au moins 48 heures à l'avance, le déplacement sera facturé (ou la visite sera considérée comme due).",
    "Signaler sans délai au Prestataire tout dysfonctionnement, bruit anormal ou fuite constatée.",
    "Ne pas faire intervenir un tiers sur l'installation pendant la durée du contrat sans en informer le Prestataire. L'intervention d'un tiers non agréé sur le circuit frigorifique ou électrique entraîne la suspension immédiate de la garantie de service ou la résiliation du contrat aux torts exclusifs du Client.",
    "Utiliser l'installation conformément aux préconisations du fabricant et du Prestataire.",
    "Régler le prix des prestations selon les modalités prévues à l'article Prix et modalités de paiement.",
  ],
  b2b: [
    "Permettre l'accès à l'installation aux dates convenues pour la réalisation des visites d'entretien.",
    "Signaler sans délai au Prestataire tout dysfonctionnement, bruit anormal ou fuite constatée.",
    "Ne pas faire intervenir un tiers sur l'installation pendant la durée du contrat sans en informer le Prestataire.",
    "Utiliser l'installation conformément aux préconisations du fabricant et du Prestataire.",
    "Régler le prix des prestations selon les modalités prévues à l'article Prix et modalités de paiement.",
  ],
};

const CONTRAT_RECONDUCTION = {
  b2c:
    "En cas de contrat assorti d'une clause de reconduction tacite, le Prestataire reproduit ci-dessous, conformément à l'article L. 215-4 du Code de la consommation, les dispositions légales applicables :\n\n" +
    "Article L. 215-1 du Code de la consommation :\n" +
    "« Pour les contrats de prestations de services conclus pour une durée déterminée avec une clause de reconduction tacite, le professionnel prestataire de services informe le consommateur par écrit, par lettre nominative ou courrier électronique dédié, au plus tôt trois mois et au plus tard un mois avant le terme de la période autorisant le rejet de la reconduction, de la possibilité de ne pas reconduire le contrat qu'il a conclu avec une clause de reconduction tacite. Cette information, délivrée dans des termes clairs et compréhensibles, mentionne, dans un encadré apparent, la date limite de résiliation.\n\n" +
    "Lorsque cette information ne lui a pas été adressée conformément aux dispositions du premier alinéa, le consommateur peut mettre fin gratuitement au contrat, à tout moment, à compter de la date de reconduction.\n\n" +
    "Les avances effectuées après la dernière date de reconduction ou, s'agissant des contrats à durée indéterminée, après la date de transformation du contrat initial à durée déterminée, sont dans ce cas remboursées dans un délai de trente jours à compter de la date de résiliation, déduction faite des sommes correspondant, jusqu'à celle-ci, à l'exécution du contrat. »\n\n" +
    "Article L. 215-3 du Code de la consommation :\n" +
    "« Les dispositions du présent chapitre sont également applicables aux contrats conclus entre des professionnels et des non-professionnels. »\n\n" +
    "Article L. 241-3 du Code de la consommation :\n" +
    "« Lorsque le professionnel n'a pas procédé aux remboursements dans les conditions prévues à l'article L. 215-1, les sommes dues sont productives d'intérêts au taux légal. »",
  b2b:
    "À l'issue de sa durée initiale mentionnée ci-dessus, le présent contrat se renouvelle de plein droit par tacite reconduction pour des périodes successives de douze (12) mois, sauf dénonciation par l'une ou l'autre des parties.\n\n" +
    "Pour faire obstacle à la reconduction tacite, la partie qui souhaite résilier le contrat devra notifier sa décision à l'autre partie par lettre recommandée avec accusé de réception (LRAR). Cette notification devra être reçue au moins trois (3) mois avant la date d'échéance de la période annuelle en cours.\n\n" +
    "À défaut de résiliation dans ce délai de préavis, le contrat est reconduit pour une nouvelle année complète et les redevances de maintenance correspondantes sont intégralement dues par le Client.",
};

const CONTRAT_EXCLUSIONS =
  "Sont exclus du présent contrat, sauf stipulation contraire, et feront l'objet d'un devis séparé : les réparations, le remplacement de pièces détachées, les recharges de fluide frigorigène consécutives à une fuite, les dommages résultant d'un usage anormal, d'un défaut d'alimentation électrique, d'un cas de force majeure, d'une intervention d'un tiers non autorisée, ou de tout événement extérieur à l'installation (dégât des eaux, choc, surtension, etc.).";

const CONTRAT_RESILIATION =
  "En cas de manquement grave de l'une des parties à ses obligations, non réparé dans un délai de trente (30) jours suivant une mise en demeure adressée par lettre recommandée avec accusé de réception restée sans effet, le contrat pourra être résilié de plein droit par la partie la plus diligente, sans préjudice de tous dommages et intérêts qui pourraient être réclamés.";

const CONTRAT_RETRACTATION =
  "Lorsque le contrat est conclu hors établissement ou à distance avec un Client consommateur, celui-ci dispose d'un délai de quatorze (14) jours francs à compter de sa conclusion pour exercer son droit de rétractation, sans avoir à justifier de motif ni à supporter de pénalités, conformément aux articles L. 221-18 et suivants du Code de la consommation. Ce droit ne s'applique pas lorsque le contrat est conclu dans les locaux professionnels du Prestataire, ni, sous réserve de l'accord exprès du Client pour une exécution immédiate, aux prestations pleinement exécutées avant la fin du délai de rétractation.";

const CONTRAT_FLUIDES =
  "Le Prestataire s'engage à respecter la réglementation relative à la manipulation, à la récupération et à la traçabilité des fluides frigorigènes fluorés (règlement (UE) n° 517/2014 et ses arrêtés d'application, décret n° 2015-1790), ainsi que les obligations relatives à l'élimination des déchets d'équipements électriques et électroniques (DEEE) en fin de vie de l'installation.";

const CONTRAT_RGPD =
  "Les données à caractère personnel communiquées par le Client dans le cadre du présent contrat sont traitées par le Prestataire aux seules fins de gestion de la relation contractuelle, conformément au règlement (UE) 2016/679 (RGPD) et à la loi n° 78-17 du 6 janvier 1978 modifiée. Le Client dispose d'un droit d'accès, de rectification, d'effacement et d'opposition qu'il peut exercer auprès du Prestataire.";

const CONTRAT_REVISION_INTRO =
  "Les prix stipulés au présent contrat sont révisés automatiquement chaque année, à la date anniversaire du contrat, afin de tenir compte de l'évolution des coûts de main-d'œuvre et de structure.\n\nLa révision s'effectue selon la formule de calcul suivante :";

const CONTRAT_REVISION_PUCES = [
  "P : Prix révisé applicable pour l'année à venir.",
  "P0 : Prix d'origine du contrat (ou prix de l'année précédente).",
  "S : Dernier indice Syntec publié par l'INSEE à la date de la révision.",
  "S0 : Indice Syntec de référence, correspondant au dernier indice connu à la date de signature du contrat (ou à la précédente date anniversaire).",
];

const CONTRAT_REVISION_FIN =
  "Si l'indice choisi venait à disparaître, la formule serait appliquée en utilisant l'indice de substitution officiellement désigné, ou à défaut, l'indice le plus proche de la profession. La révision de prix s'impose aux deux parties.";

const CONTRAT_MEDIATION =
  "En cas de litige, le Client est invité à adresser sa réclamation par écrit au Prestataire. À défaut de solution amiable, et conformément aux articles L. 616-1 et suivants du Code de la consommation, le Client consommateur a la possibilité de recourir gratuitement au service de médiation suivant :";

const CONTRAT_DROIT_APPLICABLE =
  "Le présent contrat est soumis au droit français. À défaut de résolution amiable ou de recours à la médiation, tout litige relatif à sa formation, son exécution ou son interprétation relève de la compétence des juridictions du ressort du domicile du défendeur ou, si le Client est un professionnel, du tribunal compétent du siège du Prestataire, sous réserve des règles d'ordre public applicables aux consommateurs.";

// Numéro de contrat : date de prise d'effet + nom du client.
// Ex. CTR-20261018-AGULLO, ou CTR-20261018-SARLDUPONT pour un professionnel.
function numeroContrat(dateIso, client) {
  const m = String(dateIso || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  const jour = m ? m[1] + m[2] + m[3] : isoLocalAujourdhui().replace(/-/g, "");
  const brut = client?.raisonSociale ? client.raisonSociale : String(client?.nom || "").split(/\s+/)[0];
  const nom = String(brut || "")
    .toUpperCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 16);
  return "CTR-" + jour + "-" + (nom || "CLIENT");
}

// La périodicité écrite sur le contrat : le texte saisi, complété tout seul
// par le mois d'intervention choisi (sans le répéter s'il est déjà écrit).
function textePeriodicite(saisie, mois) {
  const base = String(saisie || "").trim() || "Annuelle";
  const nomMois = mois ? MOIS_LISIBLES[Number(mois)] : "";
  if (!nomMois) return base;
  const sansAccent = (t) => String(t).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  if (sansAccent(base).includes(sansAccent(nomMois))) return base;
  const liaison = /^[aeiouàâéèêîôû]/i.test(nomMois) ? "d'" : "de ";
  return base.replace(/[\s,;.]+$/, "") + ", au mois " + liaison + nomMois;
}

// Date du jour au format AAAA-MM-JJ, en heure locale (pas de décalage UTC).
function isoLocalAujourdhui() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function dateFrDepuisIso(iso) {
  const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "";
}

// Montants : saisie libre à la française (virgule acceptée), TTC calculé.
function nombreDepuisSaisie(v) {
  const n = parseFloat(String(v || "").replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

// Montant TTC affiché sous le montant HT d'un rapport, selon la TVA choisie.
const TAUX_TVA_CODE = { FR_200: 20, FR_100: 10, FR_55: 5.5, FR_021: 2.1 };
function montantTtcRapport(montant, codeTva) {
  const ht = parseFloat(String(montant ?? "").replace(",", "."));
  const taux = TAUX_TVA_CODE[codeTva || "FR_200"] ?? 20;
  if (!Number.isFinite(ht)) return "Montant TTC : —";
  return `Montant TTC : ${(Math.round(ht * (1 + taux / 100) * 100) / 100).toFixed(2).replace(".", ",")} €`;
}

// Informations d'une fiche client transmises à Pennylane.
function clientPourPennylane(client, nomRapport) {
  return {
    // Facture établie au nom de l'entreprise pour un client
    // professionnel, et au nom du particulier sinon.
    nom: libelleClient(client) || nomRapport || "",
    contact: client?.nom || nomRapport || "",
    email: client?.email || "",
    adresse: client?.adresse || "",
    tel: client?.tel || "",
    siren: client?.siren || "",
    tva: client?.tva || "",
    // Nature de la fiche créée dans Pennylane : c'est la case
    // « Professionnel » de la fiche client qui décide. Pour les fiches
    // antérieures à cette case, on retombe sur les informations légales.
    professionnel:
      typeof client?.professionnel === "boolean"
        ? client.professionnel
        : !!(client?.raisonSociale || client?.siren || client?.tva),
    pennylaneId: client?.pennylaneCustomerId || null,
  };
}

function montantLisible(n) {
  if (n === null || n === undefined) return "";
  return n.toFixed(2).replace(".", ",").replace(/,00$/, "");
}

const initialReports = [];

const initialPlanning = [];

const initialDevisAFaire = [];

const initialDevisEnCours = [];

const initialFacturation = [];

const initialFournisseurs = [];

/* ---------- Icônes simples (SVG inline, pas de dépendance) ---------- */
const Icon = ({ name, size = 18 }) => {
  const paths = {
    dashboard: "M4 4h7v9H4V4zm9 0h7v5h-7V4zm0 8h7v9h-7v-9zM4 16h7v5H4v-5z",
    report: "M6 2h9l5 5v15H6V2zm8 1.5V8h4.5",
    users: "M17 21v-2a4 4 0 00-3-3.87M9 21v-2a4 4 0 013-3.87m0-8a4 4 0 110 8 4 4 0 010-8zm8 3a4 4 0 010 8",
    calendar: "M8 2v4M16 2v4M3 9h18M4 5h16v16H4V5z",
    bouteille: "M10 2h4v3h-4zM8 5h8a3 3 0 013 3v11a3 3 0 01-3 3H8a3 3 0 01-3-3V8a3 3 0 013-3zM5 12h14",
    quote: "M6 3h12v18l-3-2-3 2-3-2-3 2V3z",
    invoice: "M4 3h16v18l-4-2-4 2-4-2-4 2V3z",
    plus: "M12 5v14M5 12h14",
    copier: "M9 9h11v11H9V9zM5 15H4V4h11v1",
    bell: "M6 8a6 6 0 1112 0c0 5 2 6 2 6H4s2-1 2-6",
    check: "M5 13l4 4L19 7",
    photo: "M4 5h4l2-2h4l2 2h4v14H4V5zm8 4a3 3 0 100 6 3 3 0 000-6z",
    trash: "M4 7h16M9 7V4h6v3m-8 0v13h10V7",
    edit: "M12 20h9M16.5 3.5a2.12 2.12 0 013 3L7 19l-4 1 1-4L16.5 3.5z",
    download: "M12 3v12m0 0l-4-4m4 4l4-4M4 21h16",
    settings: "M12 8a4 4 0 100 8 4 4 0 000-8zM19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 11-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 11-2.83-2.83l.06-.06A1.65 1.65 0 004.6 15a1.65 1.65 0 00-1.51-1H3a2 2 0 110-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 112.83-2.83l.06.06A1.65 1.65 0 009 4.6a1.65 1.65 0 001-1.51V3a2 2 0 114 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 112.83 2.83l-.06.06A1.65 1.65 0 0019.4 9a1.65 1.65 0 001.51 1H21a2 2 0 110 4h-.09a1.65 1.65 0 00-1.51 1z",
    alert: "M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z",
    sync: "M23 4v6h-6M1 20v-6h6M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15",
    chevronLeft: "M15 18l-6-6 6-6",
    chevronRight: "M9 18l6-6-6-6",
    chevronDown: "M6 9l6 6 6-6",
    chevronUp: "M18 15l-6-6-6 6",
    menu: "M3 12h18M3 6h18M3 18h18",
    navigation: "M3 11l19-9-9 19-2-8-8-2z",
    pin: "M12 21s7-6.5 7-11a7 7 0 10-14 0c0 4.5 7 11 7 11zM12 11.5a2 2 0 100-4 2 2 0 000 4z",
    phone: "M22 16.9v3a2 2 0 01-2.2 2 19.8 19.8 0 01-8.6-3.1 19.5 19.5 0 01-6-6A19.8 19.8 0 012.1 4.2 2 2 0 014.1 2h3a2 2 0 012 1.7c.1.9.3 1.8.6 2.7a2 2 0 01-.5 2.1L8.1 9.7a16 16 0 006 6l1.2-1.1a2 2 0 012.1-.5c.9.3 1.8.5 2.7.6a2 2 0 011.9 2.2z",
    close: "M18 6L6 18M6 6l12 12",
    assistant: "M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9L12 3zM19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z",
    mic: "M12 2a3 3 0 00-3 3v6a3 3 0 006 0V5a3 3 0 00-3-3zM19 10v1a7 7 0 01-14 0v-1M12 18v4M8 22h8",
    volume: "M11 5L6 9H2v6h4l5 4V5zM15.5 8.5a5 5 0 010 7M19 5a10 10 0 010 14",
    volumeOff: "M11 5L6 9H2v6h4l5 4V5zM23 9l-6 6M17 9l6 6",
    send: "M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z",
    mail: "M3 5h18v14H3V5zm0 0l9 7 9-7",
    folder: "M3 6a1 1 0 011-1h5l2 2h9a1 1 0 011 1v10a1 1 0 01-1 1H4a1 1 0 01-1-1V6z",
    truck: "M1 4h14v12H1V4zm14 4h4l4 4v4h-8V8zM5.5 19a2 2 0 100-4 2 2 0 000 4zm13 0a2 2 0 100-4 2 2 0 000 4z",
  };
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[name] || ""} />
    </svg>
  );
};

/* ---------- Bouton Supprimer avec confirmation intégrée (pas de window.confirm,
   qui est bloqué dans certains environnements — clic une fois pour armer, une
   seconde fois pour confirmer, ou "Annuler" pour revenir en arrière) ---------- */
function DeleteButton({ onConfirm, label = "Supprimer" }) {
  const [armed, setArmed] = useState(false);

  if (armed) {
    return (
      <span className="delete-confirm-group" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          className="btn-small btn-danger-solid"
          onClick={() => { setArmed(false); onConfirm(); }}
        >
          Confirmer
        </button>
        <button type="button" className="btn-ghost small" onClick={() => setArmed(false)}>
          Annuler
        </button>
      </span>
    );
  }

  return (
    <button
      type="button"
      className="btn-ghost small btn-danger"
      onClick={(e) => { e.stopPropagation(); setArmed(true); }}
    >
      <Icon name="trash" size={14} /> {label}
    </button>
  );
}

/* ---------- Adresse cliquable : ouvre l'application de navigation ----------
   Sur iPhone/iPad on passe par maps.apple.com, qui ouvre directement Plans ;
   ailleurs (Android, ordinateur) par Google Maps, qui propose l'application
   installée — Waze compris — ou bascule dans le navigateur. */
function lienNavigation(adresse) {
  const q = encodeURIComponent(adresse || "");
  const ua = typeof navigator !== "undefined" ? navigator.userAgent || "" : "";
  const estApple = /iPad|iPhone|iPod/.test(ua) || (typeof navigator !== "undefined" && navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  return estApple ? `https://maps.apple.com/?q=${q}` : `https://www.google.com/maps/search/?api=1&query=${q}`;
}

function AdresseLien({ adresse, className }) {
  if (!adresse || !adresse.trim()) return null;
  return (
    <a
      className={"adresse-lien" + (className ? " " + className : "")}
      href={lienNavigation(adresse)}
      target="_blank"
      rel="noreferrer"
      onClick={(e) => e.stopPropagation()}
      title="Ouvrir dans votre application de navigation"
    >
      <Icon name="pin" size={13} />
      <span>{adresse}</span>
    </a>
  );
}

/* Pour un client professionnel, on affiche partout sa raison sociale plutôt
   que le nom du contact. En base, c'est toujours le nom de la fiche qui est
   enregistré sur les rapports, tâches, devis et factures : lui seul fait le
   lien entre les modules, l'affichage est donc résolu à la volée. */
function libelleClient(c) {
  if (!c) return "";
  return c.raisonSociale && c.raisonSociale.trim() ? c.raisonSociale : c.nom;
}

// Adresse à faire figurer sur un rapport : celle du lieu d'intervention quand
// elle a été saisie (chantier du client d'un client, résidence secondaire...),
// sinon celle de la fiche client.
function adresseDuRapport(report, clients) {
  if (report?.adresseSite && report.adresseSite.trim()) return report.adresseSite.trim();
  const fiche = (clients || []).find((c) => c.nom === report?.client);
  return (fiche && fiche.adresse) || "";
}

// Durée d'une tâche en heures ("30min", "1h30", "8h"...). Sert à savoir si une
// journée est remplie, et non seulement combien d'interventions s'y trouvent.
function dureeEnHeures(duree) {
  const t = String(duree || "").trim().toLowerCase();
  if (!t) return 0;
  const min = t.match(/^(\d+)\s*min$/);
  if (min) return Number(min[1]) / 60;
  const hm = t.match(/^(\d+)\s*h\s*(\d+)?$/);
  if (hm) return Number(hm[1]) + (hm[2] ? Number(hm[2]) / 60 : 0);
  return 0;
}

// Une journée est considérée pleine à partir de 7 heures d'intervention : une
// seule intervention à la journée suffit donc à la marquer comme telle.
const HEURES_JOURNEE_PLEINE = 7;

function nomAffiche(nomStocke, clients) {
  const c = (clients || []).find((cl) => cl.nom === nomStocke);
  return c ? libelleClient(c) : nomStocke;
}

// Met en forme un numéro par groupes de deux chiffres, à la saisie comme à
// l'affichage : "0637123456" devient "06 37 12 34 56". Pour un numéro français
// écrit à l'international, le chiffre qui suit l'indicatif reste isolé, comme
// le veut l'usage : "+33 6 37 12 34 56".
function formaterTelephone(valeur) {
  const brut = String(valeur || "");
  const international = brut.trim().startsWith("+");
  const chiffres = brut.replace(/\D/g, "").slice(0, 15);
  if (!chiffres) return international ? "+" : "";

  if (international) {
    const indicatif = chiffres.slice(0, 2);
    let reste = chiffres.slice(2);
    let premier = "";
    if (indicatif === "33") {
      premier = reste.slice(0, 1);
      reste = reste.slice(1);
    }
    const groupes = (reste.match(/.{1,2}/g) || []).join(" ");
    return ["+" + indicatif, premier, groupes].filter(Boolean).join(" ");
  }

  return (chiffres.match(/.{1,2}/g) || []).join(" ");
}

/* ---------- Téléphone cliquable : lance l'appel ----------
   Espaces, points et tirets sont retirés du numéro composé, sinon certains
   téléphones refusent le lien ; l'affichage, lui, reste tel que saisi. */
function TelephoneLien({ numero, className }) {
  if (!numero || !String(numero).trim()) return null;
  const compose = String(numero).replace(/[^\d+]/g, "");
  return (
    <a
      className={"telephone-lien" + (className ? " " + className : "")}
      href={`tel:${compose}`}
      onClick={(e) => e.stopPropagation()}
      title="Appeler ce numéro"
    >
      <Icon name="phone" size={13} />
      <span>{formaterTelephone(numero)}</span>
    </a>
  );
}

/* ---------- Petit composant Jauge (élément signature) ---------- */
function Jauge({ value, max, label, onClick }) {
  const pct = Math.min(1, value / max);
  // L'arc part de la gauche (180°) et tourne jusqu'à la droite (360°) : l'aiguille
  // doit suivre exactement le même repère, sinon elle est décalée d'un quart de tour.
  const angle = 180 + pct * 180;
  return (
    <div className={"jauge" + (onClick ? " jauge-clickable" : "")} onClick={onClick} role={onClick ? "button" : undefined}>
      <svg viewBox="0 0 120 70" width="120" height="70">
        <path className="jauge-piste" d="M10,65 A50,50 0 0,1 110,65" fill="none" strokeWidth="8" strokeLinecap="round" />
        <path d="M10,65 A50,50 0 0,1 110,65" fill="none" stroke="url(#gaugeGrad)" strokeWidth="8" strokeLinecap="round" strokeDasharray={`${pct * 157} 157`} />
        <defs>
          <linearGradient id="gaugeGrad" x1="0" y1="0" x2="1" y2="0">
            <stop className="jauge-grad-debut" offset="0%" />
            <stop className="jauge-grad-fin" offset="100%" />
          </linearGradient>
        </defs>
        <line x1="60" y1="65" x2={60 + 38 * Math.cos((angle * Math.PI) / 180)} y2={65 + 38 * Math.sin((angle * Math.PI) / 180)} className="jauge-aiguille" strokeWidth="2.5" strokeLinecap="round" />
        <circle className="jauge-pivot" cx="60" cy="65" r="3.5" />
      </svg>
      <div className="jauge-val">{value}</div>
      <div className="jauge-label">{label}</div>
    </div>
  );
}

/* ---------- Journal des incidents ----------
   Garde sur l'appareil la trace des derniers incidents (erreur d'affichage,
   erreur inattendue, fermeture brutale pendant la création d'un PDF), pour
   pouvoir en trouver la cause. Visible dans Paramètres → Incidents. */
const CLE_JOURNAL = "techni-pac-incidents";
const CLE_PDF_EN_COURS = "techni-pac-pdf-en-cours";
const CLE_PDF_A_EVITER = "techni-pac-pdf-a-eviter";

function lireStockage(cle, defaut) {
  try { const v = localStorage.getItem(cle); return v ? JSON.parse(v) : defaut; } catch (_e) { return defaut; }
}
function ecrireStockage(cle, valeur) {
  try {
    if (valeur === null) localStorage.removeItem(cle);
    else localStorage.setItem(cle, JSON.stringify(valeur));
  } catch (_e) { /* stockage indisponible : tant pis */ }
}
/* Conversation avec l'assistant gardée sur l'appareil (une semaine au plus
   sans y toucher) : fermer l'application ne fait rien perdre. */
const CLE_CONVERSATION_ASSISTANT = "techni-pac-assistant-conversation";
const CLE_SAISIE_ASSISTANT = "techni-pac-assistant-saisie";
const DUREE_CONVERSATION_ASSISTANT = 7 * 24 * 3600 * 1000;
function conversationAssistantEnregistree() {
  const c = lireStockage(CLE_CONVERSATION_ASSISTANT, null);
  if (!c || !Array.isArray(c.messages) || Date.now() - (c.majLe || 0) > DUREE_CONVERSATION_ASSISTANT) return { messages: [], actions: [] };
  return { messages: c.messages, actions: Array.isArray(c.actions) ? c.actions : [] };
}
const heureMessage = (t) => { if (!t) return ""; const d = new Date(t); return `${d.getHours()}h${String(d.getMinutes()).padStart(2, "0")}`; };
const SUGGESTIONS_ICONES = ["assistant", "calendar", "quote", "invoice"];
// Petit avatar rond de l'assistant, aux couleurs de l'application.
const AvatarAssistant = ({ grand = false }) => (
  <span className={"assistant-avatar" + (grand ? " avatar-grand" : "")} aria-hidden="true"><Icon name="assistant" size={grand ? 24 : 15} /></span>
);
const salutation = () => (new Date().getHours() >= 18 || new Date().getHours() < 5 ? "Bonsoir" : "Bonjour");

function lireIncidents() { return lireStockage(CLE_JOURNAL, []); }
function noterIncident(type, message, detail = "") {
  const liste = lireIncidents();
  liste.unshift({ quand: new Date().toISOString(), type, message: String(message || "").slice(0, 300), detail: String(detail || "").slice(0, 1500), page: String(window.location.search || "") });
  ecrireStockage(CLE_JOURNAL, liste.slice(0, 15));
}

if (typeof window !== "undefined" && !window.__journalIncidents) {
  window.__journalIncidents = true;
  window.addEventListener("error", (e) => noterIncident("erreur", e.message, e.error?.stack || `${e.filename}:${e.lineno}`));
  window.addEventListener("unhandledrejection", (e) => {
    const r = e.reason;
    // Coupures réseau courantes : pas un plantage.
    if (/Failed to fetch|NetworkError|Load failed|AbortError/i.test(String(r?.message || r))) return;
    noterIncident("erreur", r?.message || String(r), r?.stack || "");
  });
  // L'application s'était fermée en pleine création d'un PDF (sur iPhone,
  // c'est le signe que la mémoire a manqué) : on le note, et cet appareil ne
  // retentera plus ce rapport (un autre appareil, comme le PC, s'en chargera).
  const pdf = lireStockage(CLE_PDF_EN_COURS, null);
  if (pdf?.id) {
    noterIncident("fermeture", `L'application s'est fermée pendant la création du PDF du rapport « ${pdf.client || pdf.id} » pour OneDrive.`);
    const aEviter = lireStockage(CLE_PDF_A_EVITER, []);
    if (!aEviter.includes(pdf.id)) ecrireStockage(CLE_PDF_A_EVITER, [...aEviter, pdf.id].slice(-50));
    ecrireStockage(CLE_PDF_EN_COURS, null);
  }
}

// Erreur d'affichage : au lieu d'une page blanche, un message et un bouton
// pour relancer l'application.
class ProtectionAffichage extends React.Component {
  constructor(props) { super(props); this.state = { erreur: null }; }
  static getDerivedStateFromError(erreur) { return { erreur }; }
  componentDidCatch(erreur, info) { noterIncident("affichage", erreur?.message || String(erreur), (erreur?.stack || "") + "\n" + (info?.componentStack || "")); }
  render() {
    if (!this.state.erreur) return this.props.children;
    const e = this.state.erreur;
    return (
      <div style={{ minHeight: "100vh", padding: "48px 20px", fontFamily: "-apple-system, system-ui, sans-serif", background: "#EEF2F1", color: "#1B2733" }}>
        <div style={{ maxWidth: 520, margin: "0 auto", background: "#fff", borderRadius: 14, padding: 22, boxShadow: "0 4px 18px rgba(0,0,0,0.08)" }}>
          <h2 style={{ marginTop: 0 }}>Oups, un problème d'affichage</h2>
          <p>Tes données ne sont pas perdues. Fais une capture de cet écran pour Claude, puis appuie sur « Relancer ».</p>
          <pre style={{ whiteSpace: "pre-wrap", fontSize: 12, background: "#F4F6F6", padding: 12, borderRadius: 8, maxHeight: 260, overflow: "auto" }}>
            {String(e?.message || e)}{"\n"}{String(e?.stack || "").split("\n").slice(0, 6).join("\n")}
          </pre>
          <button onClick={() => window.location.reload()} style={{ marginTop: 8, padding: "12px 20px", borderRadius: 10, border: 0, background: "#2F6FA3", color: "#fff", fontSize: 16, fontWeight: 600 }}>
            Relancer
          </button>
        </div>
      </div>
    );
  }
}

function IncidentsSection() {
  const [liste, setListe] = useState(lireIncidents);
  return (
    <section className="card">
      <h3>Incidents</h3>
      <p className="hint">Derniers problèmes rencontrés sur cet appareil. En cas de souci, fais une capture de cette liste pour Claude.</p>
      {liste.length === 0 ? (
        <p className="empty">Aucun incident enregistré.</p>
      ) : (
        <>
          <ul className="incidents">
            {liste.map((x, i) => (
              <li key={i}>
                <strong>{new Date(x.quand).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })}</strong> · {x.type}
                <div>{x.message}</div>
                {x.detail && <div className="incident-detail">{x.detail.split("\n").slice(0, 3).join(" ← ")}</div>}
              </li>
            ))}
          </ul>
          <button className="btn-ghost small" onClick={() => { ecrireStockage(CLE_JOURNAL, []); setListe([]); }}>Effacer la liste</button>
        </>
      )}
    </section>
  );
}

/* ---------- Écran d'accueil ----------
   Affiché à l'ouverture de l'appli (une fois connecté) : le soleil se lève,
   « Bonjour Adrian » s'écrit, puis le programme et la météo du jour. Le
   matin, à la première ouverture de la journée, une voix fait le mini-point.
   Un appui passe l'écran. Réglages dans Paramètres → Apparence (par appareil). */
const CLE_ACCUEIL_ACTIF = "techni-pac-accueil";
const CLE_ACCUEIL_VOIX = "techni-pac-accueil-voix";
const CLE_ACCUEIL_VOIX_JOUR = "techni-pac-accueil-voix-jour";
const CLE_ACCUEIL_SESSION = "techni-pac-accueil-vu";
// Prénom gardé sur l'appareil : l'accueil s'affiche avant la fin du
// chargement des Paramètres, il le connaît ainsi dès la première lettre.
const CLE_ACCUEIL_PRENOM = "techni-pac-accueil-prenom";
const CLE_METEO_DOMICILE = "techni-pac-meteo-domicile";
const CLE_METEO_CACHE = "techni-pac-meteo";

const lireLocal = (cle) => { try { return localStorage.getItem(cle); } catch (_e) { return null; } };
const ecrireLocal = (cle, valeur) => { try { localStorage.setItem(cle, valeur); } catch (_e) { /* stockage indisponible */ } };
const lireJson = (cle) => { try { return JSON.parse(lireLocal(cle) || "null"); } catch (_e) { return null; } };

const accueilActif = () => lireLocal(CLE_ACCUEIL_ACTIF) !== "false";
const voixAccueilActive = () => lireLocal(CLE_ACCUEIL_VOIX) !== "false";
// Débrief du jour lu juste après le mini-point du matin.
const CLE_ACCUEIL_DEBRIEF = "techni-pac-accueil-debrief";
const debriefAccueilActif = () => lireLocal(CLE_ACCUEIL_DEBRIEF) !== "false";

// Ouverture par un raccourci Siri ou une notification (?onglet=...) : on va
// droit au but, sans accueil. Lu au chargement, avant que l'adresse soit nettoyée.
const OUVERTURE_DIRECTE = (() => {
  try { return new URLSearchParams(window.location.search).has("onglet"); } catch (_e) { return false; }
})();

// Une seule fois par lancement de l'appli (pas à chaque rechargement de la page).
function accueilAPresenter() {
  if (OUVERTURE_DIRECTE || !accueilActif()) return false;
  try {
    if (sessionStorage.getItem(CLE_ACCUEIL_SESSION)) return false;
    sessionStorage.setItem(CLE_ACCUEIL_SESSION, "1");
  } catch (_e) { /* sans sessionStorage, on l'affiche */ }
  return true;
}

function momentDeLaJournee(date = new Date()) {
  const h = date.getHours();
  if (h >= 18) return "soir";
  if (h >= 12) return "journee";
  return "matin";
}

const heureLisible = (h) => {
  const m = String(h || "").match(/^(\d{1,2}):(\d{2})/);
  if (!m) return "";
  return `${parseInt(m[1], 10)}h${m[2] === "00" ? "" : m[2]}`;
};

function jourCible(moment) {
  const d = new Date();
  if (moment === "soir") d.setDate(d.getDate() + 1);
  return toLocalISODate(d);
}

// Programme du jour (ou de demain le soir) : mêmes règles que le tableau de bord.
function programmeDuJour(planning, iso) {
  const liste = planning || [];
  const vacances = liste.some((p) => estVacances(p) && couvreJour(p, iso));
  const taches = liste
    .filter((p) => !p.fait && p.categorie !== "relance" && !estVacances(p) && couvreJour(p, iso))
    .sort((a, b) => String(a.heure && a.heure !== "—" ? a.heure : "99").localeCompare(String(b.heure && b.heure !== "—" ? b.heure : "99")));
  const avecHeure = taches.find((p) => heureLisible(p.heure));
  return { nombre: taches.length, premiere: avecHeure ? heureLisible(avecHeure.heure) : "", vacances, taches };
}

/* --- Météo (Open-Meteo : gratuit, sans clé) --- */
// Codes météo OMM → pastille et phrase lue.
function decrireTemps(code) {
  const c = Number(code);
  if (c === 0) return { icone: "☀️", court: "Ensoleillé", phrase: "une journée ensoleillée" };
  if (c === 1 || c === 2) return { icone: "🌤️", court: "Éclaircies", phrase: "une journée avec des éclaircies" };
  if (c === 3) return { icone: "☁️", court: "Couvert", phrase: "une journée nuageuse" };
  if (c === 45 || c === 48) return { icone: "🌫️", court: "Brouillard", phrase: "une journée avec du brouillard" };
  if (c >= 51 && c <= 57) return { icone: "🌦️", court: "Bruine", phrase: "une journée avec de la bruine" };
  if ((c >= 61 && c <= 67) || (c >= 80 && c <= 82)) return { icone: "🌧️", court: "Pluie", phrase: "une journée pluvieuse" };
  if ((c >= 71 && c <= 77) || c === 85 || c === 86) return { icone: "❄️", court: "Neige", phrase: "une journée neigeuse" };
  if (c >= 95) return { icone: "⛈️", court: "Orages", phrase: "une journée orageuse" };
  return { icone: "🌤️", court: "Variable", phrase: "un temps variable" };
}

function avecDelai(promesse, ms) {
  return Promise.race([promesse, new Promise((_, rejet) => setTimeout(() => rejet(new Error("délai")), ms))]);
}

// Domicile : l'adresse saisie dans Paramètres → Informations de l'entreprise,
// convertie en coordonnées une seule fois (gardée tant qu'elle ne change pas).
async function positionDomicile(adresse, ville) {
  const cle = [adresse, ville].filter(Boolean).join(", ").trim();
  const enCache = lireJson(CLE_METEO_DOMICILE);
  // Paramètres pas encore chargés à l'ouverture : on reprend le domicile connu.
  if (!cle) return enCache;
  if (enCache && enCache.cle === cle) return enCache;
  const garder = (lat, lon) => {
    const p = { lat: +Number(lat).toFixed(3), lon: +Number(lon).toFixed(3), cle };
    ecrireLocal(CLE_METEO_DOMICILE, JSON.stringify(p));
    return p;
  };
  try {
    const r = await avecDelai(fetch(`https://api-adresse.data.gouv.fr/search/?q=${encodeURIComponent(cle)}&limit=1`), 3000);
    const j = await r.json();
    const c = j?.features?.[0]?.geometry?.coordinates;
    if (c) return garder(c[1], c[0]);
  } catch (_e) { /* on essaie avec la ville seule */ }
  const nomVille = String(ville || "").replace(/\b\d{5}\b/g, "").trim();
  if (!nomVille) return null;
  try {
    const r = await avecDelai(fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(nomVille)}&count=1&language=fr&countryCode=FR`), 3000);
    const j = await r.json();
    const lieu = j?.results?.[0];
    if (lieu) return garder(lieu.latitude, lieu.longitude);
  } catch (_e) { /* réseau indisponible */ }
  return null;
}

// Position actuelle de l'iPhone (une position de moins de 30 min suffit).
// Position de l'iPhone pour la météo de l'après-midi. Sur iPhone, une appli
// web redemande souvent l'autorisation : on ne la demande donc que si
// l'option est cochée (Paramètres → Apparence), et on garde la dernière
// position 3 heures pour ne pas la redemander à chaque ouverture.
const CLE_METEO_POSITION = "techni-pac-meteo-position";
const CLE_METEO_POSITION_DERNIERE = "techni-pac-meteo-position-derniere";
const meteoPositionActive = () => lireLocal(CLE_METEO_POSITION) === "true";
async function positionIphone() {
  if (!meteoPositionActive()) return null;
  try {
    const garde = JSON.parse(lireLocal(CLE_METEO_POSITION_DERNIERE) || "null");
    if (garde && Date.now() - garde.t < 3 * 3600 * 1000) return { lat: garde.lat, lon: garde.lon };
  } catch (_e) { /* ignoré */ }
  try {
    if (navigator.permissions?.query) {
      const etat = await avecDelai(navigator.permissions.query({ name: "geolocation" }), 800);
      if (etat.state === "denied") return null;
    }
  } catch (_e) { /* API absente (Safari ancien) : on tente quand même */ }
  if (!navigator.geolocation) return null;
  try {
    const pos = await new Promise((ok, ko) =>
      navigator.geolocation.getCurrentPosition(ok, ko, { enableHighAccuracy: false, timeout: 3500, maximumAge: 3 * 3600 * 1000 })
    );
    const p = { lat: +pos.coords.latitude.toFixed(3), lon: +pos.coords.longitude.toFixed(3) };
    ecrireLocal(CLE_METEO_POSITION_DERNIERE, JSON.stringify({ ...p, t: Date.now() }));
    return p;
  } catch (_e) {
    return null; // refus ou délai dépassé
  }
}

// Le matin (et le soir, pour la météo du lendemain) : le domicile.
// L'après-midi : là où se trouve l'iPhone. Chacun sert de secours à l'autre.
async function positionPourMeteo(source, domicile) {
  if (source === "iphone") return (await positionIphone()) || (await positionDomicile(domicile.adresse, domicile.ville));
  return (await positionDomicile(domicile.adresse, domicile.ville)) || (await positionIphone());
}

// Météo du jour (ou de demain) : temps, température à 8h et à 15h, risque de
// pluie. Gardée sur l'appareil pour les ouvertures suivantes : une heure pour
// le domicile, une demi-heure pour la position de l'iPhone (on se déplace).
async function chargerMeteo(iso, source, domicile) {
  const cache = lireJson(CLE_METEO_CACHE);
  const validite = source === "iphone" ? 30 * 60 * 1000 : 3600 * 1000;
  if (cache && cache.jour === iso && cache.source === source && Date.now() - cache.le < validite) return cache.meteo;
  const pos = await positionPourMeteo(source, domicile);
  if (!pos) throw new Error("position inconnue");
  const url = "https://api.open-meteo.com/v1/forecast"
    + `?latitude=${pos.lat}&longitude=${pos.lon}`
    + "&daily=weather_code,temperature_2m_min,temperature_2m_max,precipitation_probability_max"
    + "&hourly=temperature_2m&timezone=auto&forecast_days=3";
  const r = await avecDelai(fetch(url), 4000);
  if (!r.ok) throw new Error("météo indisponible");
  const j = await r.json();
  const i = (j.daily?.time || []).indexOf(iso);
  if (i < 0) throw new Error("jour absent");
  const aHeure = (hh) => {
    const k = (j.hourly?.time || []).indexOf(`${iso}T${hh}:00`);
    return k >= 0 ? j.hourly.temperature_2m[k] : null;
  };
  const matin = aHeure("08") ?? j.daily.temperature_2m_min[i];
  const apresMidi = aHeure("15") ?? j.daily.temperature_2m_max[i];
  const meteo = {
    ...decrireTemps(j.daily.weather_code[i]),
    matin: Math.round(matin),
    apresMidi: Math.round(apresMidi),
    max: Math.round(j.daily.temperature_2m_max[i]),
    pluie: j.daily.precipitation_probability_max?.[i] ?? 0,
  };
  ecrireLocal(CLE_METEO_CACHE, JSON.stringify({ jour: iso, source, le: Date.now(), meteo }));
  return meteo;
}

/* --- Textes --- */
const SALUTS = { matin: "Bonjour", journee: "Bon après-midi", soir: "Bonsoir" };

function phraseMeteo(m, demain) {
  let t = `Les prévisions météo indiquent ${m.phrase}${demain ? " demain" : ""}, avec une température de ${m.matin} degrés le matin et de ${m.apresMidi} degrés l'après-midi.`;
  if (m.pluie >= 40) t += ` Risque de pluie de ${m.pluie} pour cent.`;
  if (m.max >= 30) t += " Forte chaleur attendue, pense à bien boire.";
  return t;
}

// Une intervention racontée : l'heure, son titre et chez qui
// (« À 8h30, entretien annuel Multi 5 chez OSSAU Gautier. »).
function phraseIntervention(p, { avecHeure = true } = {}) {
  const heure = heureLisible(p.heure);
  const titre = String(p.titre || "").trim().replace(/[.\s]+$/, "") || "une intervention";
  const client = String(p.client || "").trim();
  const t = `${avecHeure && heure ? `À ${heure}, ` : ""}${titre}${client ? ` chez ${client}` : ""}`;
  return t.charAt(0).toUpperCase() + t.slice(1) + ".";
}

function texteDuPoint({ salut, programme, meteo, demain }) {
  const quand = demain ? "demain" : "aujourd'hui";
  let t = `${salut}.`;
  if (programme) {
    const taches = programme.taches || [];
    if (programme.vacances) t += demain ? " Demain, tu es en vacances." : " Tu es en vacances aujourd'hui, profite bien.";
    else if (programme.nombre === 0) t += ` Tu n'as pas d'intervention prévue ${quand}.`;
    else if (programme.nombre === 1) {
      const heure = heureLisible(taches[0]?.heure);
      t += ` Tu as une intervention ${quand}${heure ? `, à ${heure}` : ""}.`;
      if (taches[0]) t += " " + phraseIntervention(taches[0], { avecHeure: false });
    } else {
      t += ` Tu as ${programme.nombre} interventions ${quand}.`;
      taches.slice(0, 4).forEach((p) => { t += " " + phraseIntervention(p); });
      if (taches.length > 4) t += ` Et ${taches.length - 4} autre${taches.length - 4 > 1 ? "s" : ""} dans la journée.`;
    }
  }
  if (meteo) t += " " + phraseMeteo(meteo, demain);
  return t;
}

// Lecture du mini-point. L'iPhone peut refuser de jouer un son sans appui
// sur l'écran : onRefus est alors appelé (et onDemarre jamais).
// Voix naturelle Google si elle est réglée, sinon voix de l'iPhone.
function direAccueil(texte, { onDemarre, onFin, onRefus }) {
  const voixG = voixGoogleChoisie();
  if (voixG && !voixGoogleIndisponible) {
    arreterLecture();
    const numero = numeroLecture;
    let fini = false;
    const finir = () => { if (fini || numero !== numeroLecture) return; fini = true; onFin?.(); };
    const jouer = (b64) => jouerAudio(b64, {
      onDemarre,
      onFin: finir,
      onRefus: () => { if (numero === numeroLecture) onRefus?.(); },
    });
    const pret = sonEnCache(texte, voixG);
    // Son déjà prêt (2e essai, après un appui) : il part dans le geste même.
    if (pret) { jouer(pret); return; }
    syntheseGoogle(texte, voixG)
      .then((b64) => { if (numero === numeroLecture) jouer(b64); })
      .catch(() => { if (numero === numeroLecture) direAccueilIphone(texte, { onDemarre, onFin, onRefus }); });
    return;
  }
  direAccueilIphone(texte, { onDemarre, onFin, onRefus });
}

function direAccueilIphone(texte, { onDemarre, onFin, onRefus }) {
  if (!syntheseVocaleDisponible()) { onFin?.(); return; }
  const synth = window.speechSynthesis;
  try { synth.cancel(); } catch (_e) { /* ignoré */ }
  numeroLecture += 1;
  const numero = numeroLecture;
  let fini = false;
  let demarre = false;
  const finir = () => { if (fini || numero !== numeroLecture) return; fini = true; onFin?.(); };
  const voix = choisirVoixFrancaise();
  const morceaux = decouperPourLecture(texte);
  phrasesEnCours = morceaux.map((m) => {
    const u = new SpeechSynthesisUtterance(m);
    u.lang = "fr-FR";
    if (voix) u.voice = voix;
    u.rate = 1;
    return u;
  });
  if (phrasesEnCours.length === 0) { finir(); return; }
  phrasesEnCours[0].onstart = () => { demarre = true; syntheseVocaleDebloquee = true; onDemarre?.(); };
  const derniere = phrasesEnCours[phrasesEnCours.length - 1];
  derniere.onend = finir;
  derniere.onerror = finir;
  try {
    synth.resume();
    phrasesEnCours.forEach((u) => synth.speak(u));
  } catch (_e) { finir(); return; }
  // Pas de son au bout d'1,3 s : l'iPhone a refusé.
  setTimeout(() => {
    if (demarre || fini || numero !== numeroLecture) return;
    arreterLecture();
    onRefus?.();
  }, 1300);
  setTimeout(finir, texte.length * 90 + 4000);
}

/* --- Composant --- */
const ACCUEIL_PUCES_MS = 3000;   // arrivée de la première pastille
const ACCUEIL_SORTIE_MS = 7800;  // début du fondu de sortie
const ACCUEIL_FONDU_MS = 1100;

function AccueilBienvenue({ prenom, planning, pret, domicile, voixDemandee, onFin }) {
  const [moment] = useState(() => momentDeLaJournee());
  const [debut] = useState(() => Date.now());
  const demain = moment === "soir";
  const prenomConnu = prenom || lireLocal(CLE_ACCUEIL_PRENOM) || "";
  const salut = prenomConnu ? `${SALUTS[moment]} ${prenomConnu}` : SALUTS[moment];
  const [tape, setTape] = useState("");
  const tapeRef = useRef("");
  const pretRef = useRef(pret);
  pretRef.current = pret;
  const [meteo, setMeteo] = useState(null);
  const [sortie, setSortie] = useState(null); // null | "douce" | "rapide"
  const [boutonVoix, setBoutonVoix] = useState(false);
  const [parle, setParle] = useState(false);
  const etat = useRef({ termine: false, voixFaite: false, parle: false, minuterieSortie: null });
  const reduit = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

  const programme = pret ? programmeDuJour(planning, jourCible(moment)) : null;
  // Le matin, le débrief du jour est lu juste après le mini-point.
  const debriefRef = useRef("");
  // Lecture du débrief en cours (à l'ouverture, toutes les données se
  // chargent en même temps : elle peut finir APRÈS le mini-point, qui est
  // court). On l'attend alors au lieu de sauter le débrief.
  const debriefAttente = useRef(null);
  const [litDebrief, setLitDebrief] = useState(false);
  const [attendDebrief, setAttendDebrief] = useState(false);
  useEffect(() => {
    if (!voixDemandee || moment !== "matin" || !debriefAccueilActif()) return;
    debriefAttente.current = lireDernierDebrief().then((d) => {
      if (!d || d.date !== toLocalISODate(new Date()) || !String(d.texte || "").trim()) {
        console.log("accueil : pas de débrief du jour à lire", d ? d.date : "aucun");
        return;
      }
      // Le débrief commence souvent par « Bonjour Adrian » : déjà dit.
      const corps = String(d.texte).trim().replace(/^(bonjour|salut|hello|coucou)\b[^.!?\n]{0,40}[.!?,]?\s*/i, "");
      if (!corps) return;
      const texte = "Côté débrief. " + corps;
      debriefRef.current = texte;
      // Le son est préparé pendant l'accueil : pas de blanc entre les deux.
      const voixG = voixGoogleChoisie();
      if (voixG && !voixGoogleIndisponible) {
        const propre = textepourVoix(texte).trim();
        if (propre.length <= 3000) premierePhrase(propre).filter(Boolean).forEach((morceau) => syntheseGoogle(morceau, voixG).catch(() => {}));
      }
    }).catch((e) => { console.log("accueil : débrief illisible", String(e?.message || e)); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const meteoRef = useRef(null);
  const programmeRef = useRef(null);
  meteoRef.current = meteo;
  programmeRef.current = programme;

  // Pendant l'accueil, l'appli en dessous est masquée : sur iPad, ses cartes
  // en verre dépoli (backdrop-filter) passaient par-dessus l'écran d'accueil
  // et l'affichage se mélangeait. Elle réapparaît pour le fondu de sortie.
  useEffect(() => {
    document.documentElement.classList.add("accueil-ouvert");
    return () => document.documentElement.classList.remove("accueil-ouvert");
  }, []);
  useEffect(() => {
    if (sortie) document.documentElement.classList.remove("accueil-ouvert");
  }, [sortie]);

  const terminer = (vite) => {
    if (etat.current.termine) return;
    etat.current.termine = true;
    clearTimeout(etat.current.minuterieSortie);
    setSortie(vite ? "rapide" : "douce");
    setTimeout(onFin, vite ? 260 : ACCUEIL_FONDU_MS);
  };
  const programmerSortie = (ms) => {
    clearTimeout(etat.current.minuterieSortie);
    etat.current.minuterieSortie = setTimeout(() => {
      // Données pas encore chargées (réseau lent) : on attend qu'elles
      // arrivent pour montrer le programme, 20 secondes au plus.
      if (!pretRef.current && Date.now() - debut < 20000) { etat.current.attentePret = true; return; }
      if (!etat.current.parle) terminer(false);
    }, Math.max(0, ms));
  };

  const lancerVoix = () => {
    etat.current.voixFaite = true;
    // Même texte pour l'essai automatique et l'appui : le son déjà préparé
    // peut alors partir tout de suite.
    const texte = etat.current.texteVoix || texteDuPoint({ salut, programme: programmeRef.current, meteo: meteoRef.current, demain });
    etat.current.texteVoix = texte;
    let demarree = false;
    direAccueil(texte, {
      onRefus: () => {
        if (etat.current.termine) return;
        etat.current.voixFaite = false;
        etat.current.parle = false;
        setParle(false);
        setBoutonVoix(true);
        programmerSortie(Math.max(ACCUEIL_SORTIE_MS, 10500) - (Date.now() - debut));
      },
      onDemarre: () => {
        demarree = true;
        etat.current.parle = true;
        setParle(true);
        setBoutonVoix(false);
        ecrireLocal(CLE_ACCUEIL_VOIX_JOUR, toLocalISODate(new Date()));
      },
      onFin: () => {
        // Puis le débrief du jour.
        const lireLeDebrief = () => {
          etat.current.debriefLu = true;
          setLitDebrief(true);
          lireAVoixHaute(debriefRef.current, () => {
            etat.current.parle = false;
            setParle(false);
            setLitDebrief(false);
            programmerSortie(1200);
          });
        };
        if (demarree && !etat.current.debriefLu && !etat.current.termine) {
          if (debriefRef.current) { lireLeDebrief(); return; }
          if (debriefAttente.current && !etat.current.attenteDebriefFaite) {
            // Pas encore arrivé : on l'attend (12 s au plus), l'écran reste affiché.
            etat.current.attenteDebriefFaite = true;
            setAttendDebrief(true);
            Promise.race([debriefAttente.current, new Promise((ok) => setTimeout(ok, 12000))]).then(() => {
              setAttendDebrief(false);
              if (etat.current.termine) return;
              if (debriefRef.current) { lireLeDebrief(); return; }
              etat.current.parle = false;
              setParle(false);
              programmerSortie(600);
            });
            return;
          }
        }
        etat.current.parle = false;
        setParle(false);
        // L'écran reste encore un peu après la dernière phrase.
        programmerSortie(demarree ? Math.max(1500, ACCUEIL_SORTIE_MS - (Date.now() - debut)) : 600);
      },
    });
    return () => demarree;
  };

  // Sortie programmée dès l'ouverture.
  useEffect(() => {
    programmerSortie(ACCUEIL_SORTIE_MS);
    return () => clearTimeout(etat.current.minuterieSortie);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Les données arrivent après l'heure de sortie prévue : on laisse le temps
  // de lire le programme qui vient d'apparaître.
  useEffect(() => {
    if (pret && etat.current.attentePret && !etat.current.termine) {
      etat.current.attentePret = false;
      programmerSortie(3500);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pret]);

  // Écriture du salut, lettre par lettre. Si le prénom arrive en cours de
  // route (premier lancement sur cet appareil), l'écriture continue avec lui.
  useEffect(() => {
    if (reduit) { tapeRef.current = salut; setTape(salut); return undefined; }
    const deja = salut.startsWith(tapeRef.current) ? tapeRef.current.length : 0;
    const minuteries = [];
    let delai = deja === 0 ? Math.max(0, 1200 - (Date.now() - debut)) : 150;
    [...salut].slice(deja).forEach((c, i) => {
      const texte = salut.slice(0, deja + i + 1);
      minuteries.push(setTimeout(() => { tapeRef.current = texte; setTape(texte); }, delai));
      delai += c === " " ? 230 : 105;
    });
    return () => minuteries.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [salut]);

  // Météo : chargée dès l'ouverture (dès que l'adresse du domicile est
  // connue, s'il faut l'attendre) ; si elle n'arrive pas, pas de pastille.
  const meteoLancee = useRef(false);
  const montee = useRef(true);
  useEffect(() => { montee.current = true; return () => { montee.current = false; }; }, []);
  useEffect(() => {
    if (meteoLancee.current) return;
    const source = moment === "journee" ? "iphone" : "domicile";
    if (source === "domicile" && !pret && !lireJson(CLE_METEO_DOMICILE)) return; // on attend les Paramètres
    meteoLancee.current = true;
    chargerMeteo(jourCible(moment), source, domicile || {}).then((m) => { if (montee.current) setMeteo(m); }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pret]);

  // Voix : essai automatique quand les pastilles arrivent (en attendant
  // un peu la météo et le planning). Si l'iPhone refuse, bouton « écouter ».
  useEffect(() => {
    if (!voixDemandee || !syntheseVocaleDisponible()) return undefined;
    let annule = false;
    const essayer = () => {
      if (annule || etat.current.termine || etat.current.voixFaite) return;
      lancerVoix();
    };
    const attente = setInterval(() => {
      const ecoule = Date.now() - debut;
      const toutEstLa = programmeRef.current && meteoRef.current;
      if (ecoule >= ACCUEIL_PUCES_MS && (toutEstLa || ecoule >= 4500)) { clearInterval(attente); essayer(); }
    }, 150);
    return () => { annule = true; clearInterval(attente); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const auToucher = () => {
    if (boutonVoix && !etat.current.voixFaite) {
      // Appui = geste de l'utilisateur : l'iPhone accepte alors de parler.
      setBoutonVoix(false);
      clearTimeout(etat.current.minuterieSortie);
      etat.current.parle = true;
      lancerVoix();
      return;
    }
    if (etat.current.parle) arreterLecture();
    etat.current.parle = false;
    terminer(true);
  };

  // Les pastilles qui arrivent en retard (données ou météo lentes) gardent
  // le rythme prévu : pas de délai supplémentaire.
  const delaiPuce = (rang) => `${Math.max(0, ACCUEIL_PUCES_MS + rang * 500 - (Date.now() - debut)) / 1000}s`;

  const puces = [];
  if (programme) {
    if (programme.vacances) puces.push(<>{demain ? "Demain" : "Aujourd'hui"} : <b>en vacances 🌴</b></>);
    else {
      puces.push(<>{demain ? "Demain" : "Aujourd'hui"} : <b>{programme.nombre === 0 ? "aucune intervention" : `${programme.nombre} intervention${programme.nombre > 1 ? "s" : ""}`}</b></>);
      if (programme.premiere) puces.push(<>Première à <b>{programme.premiere}</b></>);
    }
  }

  return (
    <div
      className={`bienvenue ${moment}` + (reduit ? " immobile" : "") + (sortie ? ` sortie-${sortie}` : "")}
      onClick={auToucher}
      role="presentation"
    >
      <div className="bienvenue-astre" />
      <div className="bienvenue-mark">TP</div>
      <div className="bienvenue-salut" aria-label={salut}>
        {/* Mot par mot, pour ne jamais couper « après-midi » en fin de ligne. */}
        {tape.split(" ").map((mot, i) => <React.Fragment key={i}>{i > 0 && " "}<span className="bienvenue-mot">{mot}</span></React.Fragment>)}
        <span className="bienvenue-curseur" />
      </div>
      <div className="bienvenue-puces">
        {puces.map((contenu, i) => (
          <div key={i} className="bienvenue-puce" style={{ animationDelay: delaiPuce(i) }}>{contenu}</div>
        ))}
        {meteo && (
          <div key="meteo" className="bienvenue-puce meteo" style={{ animationDelay: delaiPuce(2) }}>
            {meteo.icone} {demain ? "Demain " : ""}<b>{meteo.court}{meteo.pluie >= 40 ? ` ${meteo.pluie} %` : ""} · {meteo.matin}°/{meteo.apresMidi}°</b>{meteo.max >= 30 ? " 🔥" : ""}
          </div>
        )}
        {boutonVoix && <div className="bienvenue-puce ecouter" style={{ animationDelay: "0s" }}>🔊 Touche pour m'écouter</div>}
        {litDebrief && <div className="bienvenue-puce debrief" style={{ animationDelay: "0s" }}>📋 Débrief du jour · <b>touche pour passer</b></div>}
        {attendDebrief && !litDebrief && <div className="bienvenue-puce debrief" style={{ animationDelay: "0s" }}>📋 Je récupère ton débrief…</div>}
        {parle && <div className="bienvenue-onde" aria-hidden="true"><i /><i /><i /></div>}
      </div>
    </div>
  );
}

// Mémoire de l'assistant (Paramètres) : ce qu'il a retenu, modifiable à la main.
function MemoireAssistant({ memoire, onChange }) {
  const [nouvelle, setNouvelle] = useState("");
  const ajouter = () => {
    const texte = nouvelle.replace(/\s+/g, " ").trim().slice(0, 300);
    if (!texte) return;
    onChange([...memoire, { id: "m" + Date.now().toString(36), texte, le: toLocalISODate(new Date()) }].slice(-40));
    setNouvelle("");
  };
  return (
    <section className="card memoire-assistant">
      <h3>Mémoire de l'assistant</h3>
      <p className="hint">Les consignes que tu lui as données pour la suite (« mets mon numéro dans la signature des mails »…). Il les applique à chaque demande. Tu peux aussi lui dire « oublie… ».</p>
      {memoire.length === 0 && <p className="empty">Rien pour l'instant.</p>}
      <ul className="memoire-liste">
        {memoire.map((m) => (
          <li key={m.id}>
            <span className="grow">{m.texte}</span>
            <button type="button" className="icon-btn" onClick={() => onChange(memoire.filter((x) => x.id !== m.id))} aria-label="Oublier cette consigne" title="Oublier"><Icon name="trash" size={15} /></button>
          </li>
        ))}
      </ul>
      <div className="memoire-ajout">
        <input value={nouvelle} onChange={(e) => setNouvelle(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") ajouter(); }} placeholder="Ajouter une consigne…" />
        <button type="button" className="btn-ghost small" onClick={ajouter} disabled={!nouvelle.trim()}>Ajouter</button>
      </div>
    </section>
  );
}

// Réglages de l'accueil (Paramètres → Apparence), propres à cet appareil.
function ReglagesAccueil({ onRevoir }) {
  const [actif, setActif] = useState(accueilActif);
  const [voix, setVoix] = useState(voixAccueilActive);
  const [debriefLu, setDebriefLu] = useState(debriefAccueilActif);
  const [position, setPosition] = useState(meteoPositionActive);
  return (
    <div className="reglages-accueil">
      <label className="check-inline">
        <input type="checkbox" checked={actif} onChange={(e) => { setActif(e.target.checked); ecrireLocal(CLE_ACCUEIL_ACTIF, String(e.target.checked)); }} />
        Écran d'accueil à l'ouverture de l'appli
      </label>
      <label className="check-inline">
        <input type="checkbox" checked={voix} disabled={!actif} onChange={(e) => { setVoix(e.target.checked); ecrireLocal(CLE_ACCUEIL_VOIX, String(e.target.checked)); }} />
        Mini-point à voix haute le matin (première ouverture de la journée)
      </label>
      <label className="check-inline">
        <input type="checkbox" checked={debriefLu} disabled={!actif || !voix} onChange={(e) => { setDebriefLu(e.target.checked); ecrireLocal(CLE_ACCUEIL_DEBRIEF, String(e.target.checked)); }} />
        Puis le débrief du jour à voix haute
      </label>
      <label className="check-inline">
        <input type="checkbox" checked={position} disabled={!actif} onChange={(e) => { setPosition(e.target.checked); ecrireLocal(CLE_METEO_POSITION, String(e.target.checked)); }} />
        Météo de là où je suis l'après-midi (sinon celle du domicile ; l'iPhone demande la position)
      </label>
      <ChoixVoix />
      <button type="button" className="btn-ghost small" onClick={onRevoir}>Revoir l'accueil</button>
    </div>
  );
}

// Choix de la voix de lecture (accueil et assistant), propre à cet appareil.
function ChoixVoix() {
  const [liste, setListe] = useState(() => (syntheseVocaleDisponible() ? voixFrancaises() : []));
  const [choisie, setChoisie] = useState(() => lireLocal(CLE_VOIX_CHOISIE) || "");
  useEffect(() => {
    if (!syntheseVocaleDisponible()) return undefined;
    const recharger = () => setListe(voixFrancaises());
    recharger();
    window.speechSynthesis.addEventListener?.("voiceschanged", recharger);
    const t = setTimeout(recharger, 800);
    return () => { clearTimeout(t); window.speechSynthesis.removeEventListener?.("voiceschanged", recharger); };
  }, []);
  const qualite = (v) => VOIX_DE_QUALITE.test(v.name) || VOIX_DE_QUALITE.test(v.voiceURI || "");
  const triee = [...liste].sort((a, b) => Number(qualite(b)) - Number(qualite(a)) || a.name.localeCompare(b.name));
  const [google, setGoogle] = useState(voixGoogleChoisie);
  const ecouter = () => {
    syntheseVocaleDebloquee = true;
    debloquerAudio();
    voixGoogleIndisponible = false; // nouvel essai (clé tout juste installée…)
    const prenom = lireLocal(CLE_ACCUEIL_PRENOM) || "";
    lireAVoixHaute(`Bonjour${prenom ? " " + prenom : ""}. Tu as trois interventions aujourd'hui, la première à 8h30. Les prévisions météo indiquent une journée ensoleillée.`);
  };
  return (
    <div className="choix-voix">
      <label>Voix naturelle Google (en ligne)
        <select
          value={google}
          onChange={(e) => { setGoogle(e.target.value); ecrireLocal(CLE_VOIX_GOOGLE, e.target.value); voixGoogleIndisponible = false; }}
        >
          {VOIX_GOOGLE.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
          <option value="">Désactivée (voix de l'iPhone)</option>
        </select>
      </label>
      {syntheseVocaleDisponible() && (
      <label>{google ? "Voix de secours de l'iPhone (sans réseau)" : "Voix de l'iPhone"}
        <select
          value={choisie}
          onChange={(e) => { setChoisie(e.target.value); ecrireLocal(CLE_VOIX_CHOISIE, e.target.value); }}
        >
          <option value="">Automatique (la plus naturelle installée)</option>
          {triee.map((v) => (
            <option key={v.voiceURI || v.name} value={v.voiceURI || v.name}>
              {v.name}{qualite(v) ? " ★" : ""}{v.lang !== "fr-FR" ? ` (${v.lang})` : ""}
            </option>
          ))}
        </select>
      </label>
      )}
      <button type="button" className="btn-ghost small" onClick={ecouter}>Écouter</button>
      <span className="hint">
        La voix Google sert pour l'accueil et l'assistant. Si elle ne répond pas (pas de réseau, clé pas encore
        installée), la voix de l'iPhone prend le relais automatiquement.
      </span>
    </div>
  );
}

/* ---------- Mise à jour de l'application ---------- */

// Nom du fichier JavaScript principal d'une page (ex. "/assets/index-AbC123.js").
// Il change à chaque nouvelle version publiée sur Vercel.
function scriptPrincipal(html) {
  const m = String(html || "").match(/<script[^>]+src="([^"]*\/assets\/[^"]+\.js)"/);
  return m ? m[1] : "";
}

// Compare la version affichée avec celle qui est en ligne. À l'ouverture,
// une version périmée est remplacée tout de suite (rien n'est encore en cours) ;
// plus tard, un bandeau propose la mise à jour pour ne pas perdre une saisie.
function useNouvelleVersion() {
  const [disponible, setDisponible] = useState(false);
  useEffect(() => {
    const balise = document.querySelector('script[type="module"][src*="/assets/"]');
    if (!balise) return undefined; // mode développement
    const actuel = new URL(balise.getAttribute("src"), location.href).pathname;
    const ouvertA = Date.now();
    let annule = false;
    const verifier = async () => {
      if (annule || !navigator.onLine) return;
      try {
        const rep = await fetch("/?v=" + Date.now(), { cache: "no-store" });
        if (!rep.ok) return;
        const enLigne = scriptPrincipal(await rep.text());
        if (!enLigne || new URL(enLigne, location.href).pathname === actuel) return;
        if (Date.now() - ouvertA < 15000 && !sessionStorage.getItem("techni-pac-maj")) {
          sessionStorage.setItem("techni-pac-maj", "1"); // une seule fois, jamais en boucle
          location.reload();
          return;
        }
        setDisponible(true);
      } catch (_e) { /* hors ligne : on réessaiera */ }
    };
    const auRetour = () => {
      if (document.visibilityState !== "visible") return;
      navigator.serviceWorker?.getRegistration?.().then((r) => r && r.update()).catch(() => {});
      verifier();
    };
    verifier();
    document.addEventListener("visibilitychange", auRetour);
    window.addEventListener("online", verifier);
    return () => { annule = true; document.removeEventListener("visibilitychange", auRetour); window.removeEventListener("online", verifier); };
  }, []);
  return disponible;
}

function BandeauNouvelleVersion() {
  const disponible = useNouvelleVersion();
  if (!disponible) return null;
  return (
    <div className="bandeau-maj" role="status">
      <span>Une nouvelle version de l'application est disponible.</span>
      <button type="button" className="btn-primary small" onClick={() => location.reload()}>Mettre à jour</button>
    </div>
  );
}

// Enregistrements pas encore arrivés sur le serveur (réseau absent, iPad
// sorti de veille…). Ils sont gardés sur l'appareil et renvoyés tout seuls ;
// le bandeau n'apparaît que si l'envoi traîne ou a échoué, pour ne pas
// clignoter à chaque enregistrement normal.
function BandeauEnvois() {
  const { attente, erreur, refus } = useEtatEnvois();
  const [visible, setVisible] = useState(false);
  const [essai, setEssai] = useState(false);
  useEffect(() => {
    if (!attente) { setVisible(false); return undefined; }
    if (erreur) { setVisible(true); return undefined; }
    const t = setTimeout(() => setVisible(true), 4000);
    return () => clearTimeout(t);
  }, [attente, erreur]);
  if (refus && refus.length) {
    return (
      <div className="bandeau-maj bandeau-envois refus" role="alert">
        <Icon name="alert" size={16} />
        <span>Un enregistrement a été refusé par le serveur et n'est pas sauvegardé : {refus[refus.length - 1]}</span>
        <button type="button" className="btn-ghost small" onClick={effacerRefusEnvois}>OK</button>
      </div>
    );
  }
  if (!visible || !attente) return null;
  return (
    <div className="bandeau-maj bandeau-envois" role="status">
      <Icon name="sync" size={16} />
      <span>
        <strong>{attente > 1 ? `${attente} enregistrements pas encore envoyés` : "1 enregistrement pas encore envoyé"}</strong>
        <span className="bandeau-envois-detail">{erreur || "Envoi en cours…"} Il est gardé sur cet appareil, rien n'est perdu.</span>
      </span>
      <button type="button" className="btn-primary small" disabled={essai} onClick={() => { setEssai(true); relancerEnvois(); setTimeout(() => setEssai(false), 3000); }}>
        {essai ? "Envoi…" : "Réessayer"}
      </button>
    </div>
  );
}

/* ---------- App principale ---------- */

/* Touche Tab (clavier de l'iPad) : passe à la case suivante d'un formulaire
   ou d'un tableau, Maj+Tab à la précédente. Safari sur iPad ne le fait plus
   de lui-même dans l'appli installée. On reste dans la fenêtre ouverte s'il y
   en a une. Une liste à puces garde son Tab (décalage de la puce). */
const CHAMPS_TAB = 'input:not([type="hidden"]):not([type="file"]):not([type="checkbox"]):not([type="radio"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), [contenteditable="true"]';
function tabEntreCases(e) {
  // Entrée dans une case de tableau : case suivante (Maj+Entrée : précédente),
  // comme dans un tableur. Utile sur l'iPad, qui ne transmet pas toujours Tab.
  if (e.key === "Enter" && !e.isComposing && !e.defaultPrevented && !e.altKey && !e.ctrlKey && !e.metaKey && e.target?.matches?.(".editable-table input")) {
    const cases = Array.from(e.target.closest(".editable-table").querySelectorAll("input"));
    const j = cases.indexOf(e.target);
    const suivante = cases[j + (e.shiftKey ? -1 : 1)];
    e.preventDefault(); // jamais d'envoi du formulaire depuis un tableau
    if (suivante) {
      suivante.focus();
      try { suivante.select(); } catch (_e) { /* champ non sélectionnable */ }
      suivante.scrollIntoView({ block: "nearest" });
    }
    return;
  }
  if (e.key !== "Tab" || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
  const cible = e.target;
  if (!cible || !cible.matches || !cible.matches(CHAMPS_TAB)) return;
  const conteneur = cible.closest(".fenetre-box, .pdf-modal-box, [role='dialog']") || document;
  const champs = Array.from(conteneur.querySelectorAll(CHAMPS_TAB)).filter((c) => c.offsetParent !== null || c.getClientRects().length);
  const i = champs.indexOf(cible);
  if (i < 0) return;
  const suivant = champs[i + (e.shiftKey ? -1 : 1)];
  if (!suivant) return;
  e.preventDefault();
  suivant.focus();
  if (suivant.select && suivant.tagName === "INPUT") { try { suivant.select(); } catch (_e) { /* champ non sélectionnable */ } }
  suivant.scrollIntoView({ block: "nearest" });
}

export default function App() {
  useEffect(() => {
    window.addEventListener("keydown", tabEntreCases);
    return () => window.removeEventListener("keydown", tabEntreCases);
  }, []);
  return (
    <ProtectionAffichage>
      <AppContenu />
    </ProtectionAffichage>
  );
}

function AppContenu() {
  const [tab, setTab] = useState(ongletDepuisAdresse);
  const [theme, setTheme] = useState(themeEnregistre);
  // Écran d'accueil : décidé une fois, à l'ouverture de l'appli.
  const [accueil, setAccueil] = useState(() => {
    if (!accueilAPresenter()) return null;
    const aujourdhui = toLocalISODate(new Date());
    const voix = voixAccueilActive() && momentDeLaJournee() === "matin" && lireLocal(CLE_ACCUEIL_VOIX_JOUR) !== aujourdhui;
    return { cle: 1, voix };
  });
  // « Revoir l'accueil » (Paramètres) : avec la voix, quelle que soit l'heure.
  // L'appui débloque la voix sur l'iPhone pour la suite.
  const revoirAccueil = () => {
    debloquerSyntheseVocale();
    setAccueil((a) => ({ cle: (a?.cle || 1) + 1, voix: voixAccueilActive() }));
  };

  useEffect(() => { appliquerTheme(theme); }, [theme]);
  const [accent, setAccent] = useState(accentEnregistre);
  useEffect(() => { appliquerAccent(accent); }, [accent]);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const { items: clients, upsert: upsertClient, remove: removeClient, loading: loadingClients } = useSyncedCollection("clients", initialClients);
  const { items: reportsRaw, upsert: upsertReport, remove: removeReport, loading: loadingReports } = useSyncedCollection("reports", initialReports);
  const { items: planningRaw, upsert: upsertPlanning, remove: removePlanning, loading: loadingPlanning } = useSyncedCollection("planning", initialPlanning);
  const { items: devisAFaire, upsert: upsertDevisAFaire, remove: removeDevisAFaire, loading: loadingDevisAFaire } = useSyncedCollection("devis_a_faire", initialDevisAFaire);
  const { items: devisEnCours, upsert: upsertDevisEnCours, remove: removeDevisEnCours, loading: loadingDevisEnCours } = useSyncedCollection("devis_en_cours", initialDevisEnCours);
  const { items: facturation, upsert: upsertFacturation, remove: removeFacturation, loading: loadingFacturation } = useSyncedCollection("facturation", initialFacturation);
  const { settings, saveSettings, loading: loadingSettings } = useSyncedSettings(defaultSettings);
  // Prénom gardé sur l'appareil pour le prochain accueil.
  const prenomTechnicien = String(settings?.technicien?.nom || "").trim().split(/\s+/)[0] || "";
  useEffect(() => { if (prenomTechnicien) ecrireLocal(CLE_ACCUEIL_PRENOM, prenomTechnicien); }, [prenomTechnicien]);

  // Hors du chargement initial : tant que la table n'existe pas (script SQL
  // pas encore lancé), le reste de l'application fonctionne normalement.
  const { items: fournisseurs, upsert: upsertFournisseur, remove: removeFournisseur, error: erreurFournisseurs } = useSyncedCollection("fournisseurs", initialFournisseurs);
  const { items: bouteilles, upsert: upsertBouteille, remove: removeBouteille, error: erreurBouteilles } = useSyncedCollection("bouteilles", []);
  const { items: fichesDaikin, upsert: upsertFicheDaikin, remove: removeFicheDaikin, loading: loadingFichesDaikin, error: erreurFichesDaikin } = useSyncedCollection("fiches_daikin", []);
  const { items: mouvementsFluide, upsert: upsertMouvementFluide, remove: removeMouvementFluide, error: erreurMouvementsFluide } = useSyncedCollection("mouvements_fluide", []);
  // Rangement automatique des rapports validés et des contrats dans OneDrive.
  const oneDrive = useRangementOneDrive({ reports: reportsRaw, clients, settings, upsertReport, upsertClient });
  useRangementPhotos({ reports: reportsRaw, clients, upsertReport, upsertClient });

  const dataLoading = loadingClients || loadingReports || loadingPlanning || loadingDevisAFaire || loadingDevisEnCours || loadingFacturation || loadingSettings;

  // Tri stable pour un affichage cohérent, indépendant de l'ordre d'arrivée réseau.
  const reports = [...reportsRaw].sort((a, b) => (a.id < b.id ? 1 : -1));
  // Tri par date, puis par heure à l'intérieur d'une même journée : sans le
  // second critère, les interventions s'affichaient dans leur ordre de saisie.
  // Les tâches sans heure précise ("—", typiquement les rappels) ferment la marche.
  const planning = [...planningRaw].sort((a, b) => {
    const parDate = (a.date || "").localeCompare(b.date || "");
    if (parDate !== 0) return parDate;
    const heureA = a.heure && a.heure !== "—" ? a.heure : "99:99";
    const heureB = b.heure && b.heure !== "—" ? b.heure : "99:99";
    return heureA.localeCompare(heureB);
  });

  const [focusReport, setFocusReport] = useState(null);
  const [reportPrefill, setReportPrefill] = useState(null);
  const [focusClient, setFocusClient] = useState(null);
  const [pdfPreviewHtml, setPdfPreviewHtml] = useState(null);
  const [correctionPennylane, setCorrectionPennylane] = useState(null);

  const [showClientForm, setShowClientForm] = useState(false);
  const [showReportForm, setShowReportForm] = useState(false);
  const [showTaskForm, setShowTaskForm] = useState(false);
  const [showRappelForm, setShowRappelForm] = useState(false);
  const [reportType, setReportType] = useState("mise_en_service");

  // Conversation avec l'assistant, conservée ici pour ne pas être perdue
  // quand on passe d'un onglet à l'autre.
  // Elle est aussi gardée sur l'appareil : en rouvrant l'application, on
  // retrouve la conversation et les propositions encore à valider.
  const [assistantMessages, setAssistantMessages] = useState(() => conversationAssistantEnregistree().messages);
  const [assistantActions, setAssistantActions] = useState(() => conversationAssistantEnregistree().actions);
  useEffect(() => {
    ecrireStockage(CLE_CONVERSATION_ASSISTANT, assistantMessages.length || assistantActions.length
      ? { messages: assistantMessages.slice(-80), actions: assistantActions, majLe: Date.now() }
      : null);
  }, [assistantMessages, assistantActions]);
  const [assistantTexteAEnvoyer, setAssistantTexteAEnvoyer] = useState(null);

  // Enregistre une action proposée par l'assistant, une fois validée par
  // l'utilisateur. On passe par les mêmes fonctions que les formulaires, donc
  // tout se synchronise comme une saisie à la main.
  // Mémoire de l'assistant : consignes durables (« mets mon numéro dans la
  // signature »), enregistrées tout de suite dans les Paramètres.
  // Dernière mémoire connue : plusieurs habitudes validées d'affilée
  // (« Tout valider ») s'ajoutent les unes aux autres au lieu de s'écraser.
  const memoireCourante = useRef(null);
  useEffect(() => { memoireCourante.current = Array.isArray(settings.memoireAssistant) ? settings.memoireAssistant : []; }, [settings.memoireAssistant]);
  const appliquerMemoireAssistant = (actionsMemoire) => {
    let memoire = memoireCourante.current || (Array.isArray(settings.memoireAssistant) ? settings.memoireAssistant : []);
    for (const a of actionsMemoire) {
      if (a.item?.ajouter) memoire = [...memoire, a.item.ajouter].slice(-40);
      if (a.item?.retirer) memoire = memoire.filter((m) => m.id !== a.item.retirer);
    }
    memoireCourante.current = memoire;
    saveSettings({ ...settings, memoireAssistant: memoire });
  };

  const appliquerActionAssistant = (action) => {
    // Habitude apprise par l'assistant, validée : rejoint sa mémoire.
    if (action.type === "habitude" && action.item?.ajouter) {
      appliquerMemoireAssistant([action]);
      return true;
    }
    if (action.type === "planning" && action.item) {
      upsertPlanning(action.item);
      return true;
    }
    // Charge / récupération de fluide dictée à l'assistant.
    if (action.type === "fluide" && action.item?.id) {
      upsertMouvementFluide(action.item);
      return true;
    }
    if (action.type === "planning_fait" && action.planningId) {
      const tache = planningRaw.find((p) => p.id === action.planningId);
      if (!tache) return false;
      upsertPlanning({ ...tache, fait: true });
      return true;
    }
    if ((action.type === "devis_a_faire" || action.type === "devis_a_faire_maj") && action.item) {
      upsertDevisAFaire(action.item);
      return true;
    }
    // Suppression demandée à l'assistant, validée par l'utilisateur.
    if (action.type === "suppression" && action.item?.id) {
      const suppressions = {
        planning: [planningRaw, removePlanning],
        devis_a_faire: [devisAFaire, removeDevisAFaire],
        devis_en_cours: [devisEnCours, removeDevisEnCours],
        facturation: [facturation, removeFacturation],
        clients: [clients, removeClient],
        reports: [reportsRaw, removeReport],
        fournisseurs: [fournisseurs, removeFournisseur],
      };
      const [liste, supprimer] = suppressions[action.item.table] || [];
      if (!supprimer) return false;
      if (!liste.some((x) => String(x.id) === String(action.item.id))) throw new Error("cet élément n'existe plus (déjà supprimé ?)");
      supprimer(action.item.id);
      return true;
    }
    // E-mail, rangement d'une pièce jointe dans OneDrive, règle de
    // classement : exécutés côté serveur, là où se trouvent les accès.
    // E-mail avec un rapport d'intervention joint : le PDF est fabriqué ici,
    // au moment de l'envoi (inutile qu'il soit déjà dans OneDrive).
    // Contrat de maintenance joint : pris tel quel sur la fiche du client.
    if (action.type === "email" && (action.item?.rapport?.id || action.item?.contrat?.client_id)) {
      return (async () => {
        const pieces = [];
        if (action.item.rapport?.id) {
          const r = reportsRaw.find((x) => String(x.id) === String(action.item.rapport.id));
          if (!r) throw new Error("rapport introuvable (supprimé ?)");
          pieces.push({ nom: action.item.rapport.nom || "Rapport.pdf", contenu: await genererPdfBase64(await htmlRapportAvecPhotos(r, settings, clients)) });
        }
        if (action.item.contrat?.client_id) {
          const c = clients.find((x) => String(x.id) === String(action.item.contrat.client_id));
          const ks = contratsDe(c).filter((k) => k.data);
          const k = ks.find((x) => String(x.id) === String(action.item.contrat.contrat_id || "")) || ks[ks.length - 1];
          if (!k) throw new Error("plus de contrat sur la fiche de ce client");
          pieces.push({ nom: action.item.contrat.nom || k.nom || "Contrat.pdf", contenu: k.data });
        }
        await appelerAssistantExecution({ ...action, item: { ...action.item, pieces_jointes_contenu: pieces } });
        return true;
      })();
    }
    if (["email", "classer_pj", "regle", "dossier", "pennylane_fournisseur", "debrief_valider", "suppression_onedrive", "suppression_email"].includes(action.type) && action.item) {
      // « deja » : la facture était déjà dans Pennylane (rien à refaire).
      return appelerAssistantExecution(action).then((r) => (r?.deja_present ? "deja" : true));
    }
    return false;
  };

  // Interventions de la semaine en cours (du lundi au dimanche) restant à faire,
  // plutôt que l'ensemble des interventions non effectuées.
  const debutSemaine = new Date();
  debutSemaine.setDate(debutSemaine.getDate() - ((debutSemaine.getDay() + 6) % 7));
  const finSemaine = new Date(debutSemaine);
  finSemaine.setDate(finSemaine.getDate() + 6);
  const isoDebutSemaine = toLocalISODate(debutSemaine);
  const isoFinSemaine = toLocalISODate(finSemaine);
  const upcoming = planning.filter(
    (p) => !p.fait && p.categorie !== "relance" && !estVacances(p) && p.date <= isoFinSemaine && finDeTache(p) >= isoDebutSemaine
  ).length;
  const devisAFaireCount = devisAFaire.length;
  const aFacturer = facturation.filter((f) => !f.facture).length;
  const facturesNonPayees = facturation.filter((f) => !f.payee).length;
  const rappelsActifs = planning.filter((p) => p.rappel && !p.fait && p.categorie !== "intervention");

  const nav = [
    { id: "dashboard", label: "Tableau de bord", icon: "dashboard" },
    { id: "assistant", label: "Assistant", icon: "assistant" },
    { id: "rapports", label: "Interventions", icon: "report" },
    { id: "clients", label: "Clients", icon: "users" },
    { id: "planning", label: "Planning", icon: "calendar" },
    { id: "rappels", label: "Rappels", icon: "bell" },
    { id: "devis", label: "Devis", icon: "quote" },
    { id: "fluides", label: "Fluides", icon: "bouteille" },
    { id: "daikin", label: "Daikin", icon: "report" },
    { id: "fournisseurs", label: "Fournisseurs", icon: "truck" },
    { id: "facturation", label: "Facturation", icon: "invoice" },
    { id: "parametres", label: "Paramètres", icon: "settings" },
  ];

  // Une intervention est facturable selon son type, indépendamment d'un
  // éventuel devis à effectuer : les deux cohabitent très bien, par exemple un
  // dépannage facturé aujourd'hui et un devis à établir pour la réparation.
  const estFacturable = (r) => {
    if (r.type === "mise_en_service" || r.type === "entretien") return true;
    if (r.type === "diagnostic") return !!r.facturable;
    return false;
  };

  // Retrouve la fiche client rattachée à un rapport. La correspondance exacte
  // suffit presque toujours ; les deux suivantes rattrapent un nom saisi à la
  // main, avec une casse ou des accents différents, ou la raison sociale tapée
  // à la place du nom. Sans cela, la facture partait dans Pennylane avec le
  // seul nom du rapport : ni SIREN, ni TVA, ni adresse.
  const ficheDuRapport = (nomRapport) => {
    const sansAccent = (t) => (t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
    const cible = sansAccent(nomRapport);
    if (!cible) return undefined;
    const exacte =
      clients.find((c) => c.nom === nomRapport) ||
      clients.find((c) => sansAccent(c.nom) === cible) ||
      clients.find((c) => c.raisonSociale && sansAccent(c.raisonSociale) === cible);
    if (exacte) return exacte;
    // Nom incomplet dans le rapport (« POUYFOURCAT » pour la fiche
    // « POUYFOURCAT David ») : on prend la fiche si elle est la seule à
    // contenir tous ces mots. Sinon, mieux vaut ne rien deviner.
    const mots = (t) => sansAccent(t).replace(/[^a-z0-9]+/g, " ").split(" ").filter(Boolean);
    const cherches = mots(nomRapport).filter((m) => m.length >= 3);
    if (cherches.length === 0) return undefined;
    const possibles = clients.filter((c) => {
      const motsFiche = new Set([...mots(c.nom), ...mots(c.raisonSociale)]);
      return cherches.every((m) => motsFiche.has(m));
    });
    return possibles.length === 1 ? possibles[0] : undefined;
  };

  // Fiches clients déjà liées à Pennylane : mise à jour des coordonnées et
  // ajout du client dans l'onglet « Contacts » de sa fiche Pennylane.
  const [majFichesPennylane, setMajFichesPennylane] = useState(null);
  const envoyerFichesPennylane = async () => {
    const aTraiter = clients.filter((c) => c.pennylaneCustomerId && c.email);
    let faits = 0; let erreurs = 0;
    setMajFichesPennylane({ total: aTraiter.length, faits, erreurs, enCours: true });
    for (const c of aTraiter) {
      try {
        await pennylaneFindOrCreateCustomer(clientPourPennylane(c));
        faits++;
      } catch (_e) { erreurs++; }
      setMajFichesPennylane({ total: aTraiter.length, faits, erreurs, enCours: true });
      await new Promise((ok) => setTimeout(ok, 400)); // Pennylane limite le rythme des appels
    }
    setMajFichesPennylane({ total: aTraiter.length, faits, erreurs, enCours: false });
  };

  const syncFactureToPennylane = async (facturationEntry, r, { remplace } = {}) => {
    const client = ficheDuRapport(r.client);
    try {
      const { invoice, pennylaneCustomerId } = await pennylaneCreateInvoice({
        remplace,
        client: clientPourPennylane(client, r.client),
        montantHT: parseFloat(r.montant),
        // Libellé de la ligne de facture dans Pennylane : formulation commune à
        // tous les types d'intervention, plutôt que "Entretien — 08/09/2026".
        label: `Suivant rapport d'intervention du ${r.date}`,
        vatRate: codeTvaPennylane(r.tva || settings.pennylane?.tvaParDefaut) || "FR_200",
        // Titre de la section de la facture : l'objet de l'intervention.
        section: r.intro || "",
      });
      upsertFacturation({
        ...facturationEntry,
        facture: true,
        pennylaneInvoiceId: invoice.id,
        pennylaneStatus: "envoyée",
        pennylaneError: null,
        // Facture émise sans fiche client : Pennylane n'a reçu que le nom, donc
        // ni adresse, ni SIREN, ni TVA. On le signale plutôt que de le laisser
        // passer inaperçu.
        pennylaneAvertissement: client
          ? null
          : "Aucune fiche client ne correspond à ce nom : la facture est partie sans adresse ni informations légales.",
      });
      if (client && pennylaneCustomerId && client.pennylaneCustomerId !== String(pennylaneCustomerId)) {
        upsertClient({ ...client, pennylaneCustomerId: String(pennylaneCustomerId) });
      }
    } catch (e) {
      upsertFacturation({ ...facturationEntry, pennylaneStatus: "erreur", pennylaneError: String(e?.message || e) });
    }
  };

  const syncPlanningTaskFromReport = (r) => {
    if (!r.planningTaskId) return;
    const task = planning.find((p) => p.id === r.planningTaskId);
    if (task && task.fait !== !!r.valide) upsertPlanning({ ...task, fait: !!r.valide });
  };

  // Les charges / récupérations notées dans un rapport deviennent des
  // opérations de l'onglet Fluides (id stable : modifier le rapport les met à
  // jour, retirer une ligne la supprime).
  const synchroniserFluidesRapport = (r, { supprime = false } = {}) => {
    const prefixe = "fm-" + r.id + "-";
    const voulues = supprime ? [] : fluidesValides(r).map((o) => ({
      id: prefixe + o.id, date: dateRapportVersIso(r.date), client: r.client, operation: o.operation, fluide: o.fluide,
      bouteille: o.bouteille, kg: nombreFr(o.kg), rapport: r.id, notes: "",
      ...(o.poidsAvant ? { poidsAvant: o.poidsAvant, poidsApres: o.poidsApres } : {}),
    }));
    mouvementsFluide.filter((m) => String(m.id).startsWith(prefixe) && !voulues.some((v) => v.id === m.id)).forEach((m) => removeMouvementFluide(m.id));
    voulues.forEach((v) => {
      const actuel = mouvementsFluide.find((m) => m.id === v.id);
      if (!actuel || JSON.stringify({ ...actuel, updated_at: undefined }) !== JSON.stringify({ ...actuel, ...v, updated_at: undefined })) upsertMouvementFluide(v);
    });
  };

  const handleAddReport = (r) => {
    upsertReport(r);
    syncPlanningTaskFromReport(r);
    synchroniserFluidesRapport(r);

    const aUnDevisAFaire = !!(r.devisAEffectuer && r.devisAEffectuer.trim());
    const montantRenseigne = r.montant !== undefined && r.montant !== null && String(r.montant).trim() !== "";

    if (aUnDevisAFaire) {
      upsertDevisAFaire({
        id: "df" + Date.now(),
        client: r.client,
        origine: `${labelType(r.type)} du ${r.date} — ${r.devisAEffectuer.trim()}`,
        date: r.date,
        reportId: r.id,
      });
    }

    // Le devis à effectuer n'est qu'un pense-bête : il n'a aucune influence sur
    // la facturation. Toute intervention facturable crée donc sa ligne, avec ou
    // sans devis en attente.
    if (estFacturable(r)) {
      const facturationEntry = {
        id: "f" + Date.now(),
        client: r.client,
        intervention: `${labelType(r.type)} — ${r.date}`,
        montant: montantRenseigne ? `${r.montant} €` : "À chiffrer",
        facture: false,
        payee: false,
        date: r.date,
        reportId: r.id,
      };
      upsertFacturation(facturationEntry);
      if (settings.pennylane?.active && montantRenseigne) {
        syncFactureToPennylane(facturationEntry, r);
      }
    }
  };

  const handleUpdateReport = (r) => {
    const ancien = reports.find((x) => x.id === r.id);
    upsertReport(r);
    syncPlanningTaskFromReport(r);
    synchroniserFluidesRapport(r);

    // Devis à effectuer ajouté, modifié ou retiré après coup : la ligne de
    // l'onglet Devis suit. On n'agit que si le texte a réellement changé, pour
    // ne pas ressusciter une ligne déjà marquée comme créée.
    const ancienDevis = ((ancien && ancien.devisAEffectuer) || "").trim();
    const nouveauDevis = (r.devisAEffectuer || "").trim();
    if (nouveauDevis !== ancienDevis) {
      const ligneDevis = devisAFaire.find((d) => d.reportId === r.id);
      if (nouveauDevis) {
        upsertDevisAFaire({
          id: ligneDevis ? ligneDevis.id : "df" + Date.now(),
          client: r.client,
          origine: `${labelType(r.type)} du ${r.date} — ${nouveauDevis}`,
          date: r.date,
          reportId: r.id,
        });
      } else if (ligneDevis) {
        removeDevisAFaire(ligneDevis.id);
      }
    }

    // Si le montant change alors que l'intervention est déjà passée en
    // facturation, la ligne correspondante est corrigée immédiatement. La
    // facture Pennylane, elle, n'est jamais modifiée sans accord explicite.
    const ligne = facturation.find((f) => f.reportId === r.id);
    const montantModifie = ancien && String(ancien.montant || "") !== String(r.montant || "");
    if (ligne && montantModifie) {
      const ligneAJour = { ...ligne, montant: r.montant ? `${r.montant} €` : "À chiffrer" };
      upsertFacturation(ligneAJour);
      if (ligne.pennylaneInvoiceId && r.montant) {
        setCorrectionPennylane({ ligne: ligneAJour, report: r, ancienMontant: ancien.montant });
      }
    }
  };

  const appliquerCorrectionPennylane = async () => {
    const demande = correctionPennylane;
    setCorrectionPennylane(null);
    if (!demande) return;
    const { ligne, report } = demande;
    try {
      await pennylaneUpdateInvoice({
        invoiceId: ligne.pennylaneInvoiceId,
        montantHT: parseFloat(report.montant),
        label: `Suivant rapport d'intervention du ${report.date}`,
        vatRate: codeTvaPennylane(report.tva || settings.pennylane?.tvaParDefaut) || "FR_200",
      });
      upsertFacturation({ ...ligne, pennylaneStatus: "envoyée", pennylaneError: null });
    } catch (e) {
      upsertFacturation({ ...ligne, pennylaneStatus: "erreur", pennylaneError: String(e?.message || e) });
    }
  };

  const handleDeleteReport = (r) => {
    removeReport(r.id);
    synchroniserFluidesRapport(r, { supprime: true });
  };

  const handlePrint = async (r) => {
    setPdfPreviewHtml(await htmlRapportAvecPhotos(r, settings, clients));
  };

  // Passer d'un onglet à l'autre referme les formulaires de saisie : sans cela,
  // un formulaire laissé ouvert réapparaissait tel quel au retour sur l'onglet,
  // donnant l'impression d'un rapport vide en haut de la liste.
  // Jour demandé au planning (clic sur un jour de la semaine du tableau de bord).
  const [planningDateDemandee, setPlanningDateDemandee] = useState(null);
  const allerAOnglet = (id, options = {}) => {
    if (id === "planning") setPlanningDateDemandee(options.date ? { date: options.date, token: Date.now() } : null);
    setShowReportForm(false);
    setShowClientForm(false);
    setShowTaskForm(false);
    setShowRappelForm(false);
    setTab(id);
    // Sans cela, la page conserve la position de défilement de l'onglet
    // précédent et s'ouvre au milieu du contenu.
    requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: "auto" }));
  };

  const goToReport = (id) => {
    setTab("rapports");
    setFocusReport({ id, token: Date.now() });
  };

  const startReportFromTask = (task) => {
    setReportPrefill({
      client: task.client,
      reportType: guessReportType(task.titre),
      planningTaskId: task.id,
      // L'adresse du site saisie sur la tâche suit jusque dans le rapport :
      // inutile de la ressaisir pour une intervention sur un chantier.
      adresseSite: task.adresse || "",
      token: Date.now(),
    });
    setTab("rapports");
  };

  const goToClient = (clientName) => {
    setTab("clients");
    setFocusClient({ name: clientName, token: Date.now() });
  };

  const handleDeleteClient = (client) => {
    removeClient(client.id);
  };

  const togglePlanning = (id) => {
    const item = planning.find((p) => p.id === id);
    if (item) upsertPlanning({ ...item, fait: !item.fait });
  };
  const handleValidateReport = (r) => {
    const updated = { ...r, valide: !r.valide };
    upsertReport(updated);
    syncPlanningTaskFromReport(updated);
  };

  const syncPennylaneStatus = async (item) => {
    if (!item || !item.pennylaneInvoiceId) return;
    try {
      const status = await pennylaneCheckStatus(item.pennylaneInvoiceId);
      if (status.introuvable) return; // vérification automatique : on ne touche à rien
      if (status.paid && !item.payee) {
        upsertFacturation({ ...item, payee: true, pennylaneStatus: "payée" });
      } else if (!status.paid && item.pennylaneStatus !== "envoyée") {
        upsertFacturation({ ...item, pennylaneStatus: "envoyée" });
      }
    } catch (e) {
      upsertFacturation({ ...item, pennylaneStatus: "erreur", pennylaneError: String(e?.message || e) });
    }
  };

  // Bouton 🔄 d'une facture : met à jour son statut, et la remet dans
  // Pennylane si elle n'y est plus (supprimée à la main) ou, après accord, la
  // remplace si elle n'y est encore qu'un brouillon (fiche client corrigée…).
  const actualiserFacturePennylane = async (id) => {
    const item = facturation.find((f) => f.id === id);
    if (!item?.pennylaneInvoiceId) return;
    const report = reports.find((r) => r.id === item.reportId);
    const renvoyer = (ligne) => {
      if (!report || !report.montant) {
        upsertFacturation({ ...ligne, pennylaneStatus: "erreur", pennylaneError: "Impossible de retrouver le montant du rapport d'origine — vérifiez-le sur le rapport concerné." });
        return;
      }
      const enCours = { ...ligne, montant: `${report.montant} €`, pennylaneStatus: "envoi", pennylaneError: null };
      upsertFacturation(enCours);
      syncFactureToPennylane(enCours, report, { remplace: ligne.pennylaneInvoiceId });
    };
    upsertFacturation({ ...item, pennylaneStatus: "verification", pennylaneError: null });
    let statut;
    try {
      statut = await pennylaneCheckStatus(item.pennylaneInvoiceId);
    } catch (e) {
      upsertFacturation({ ...item, pennylaneStatus: "erreur", pennylaneError: String(e?.message || e) });
      return;
    }
    if (statut.introuvable) { renvoyer(item); return; }
    if (statut.status === "draft" && !statut.paid) {
      if (window.confirm("Cette facture est encore en brouillon dans Pennylane.\n\nLa remplacer par une version à jour (fiche client, montant, TVA) ?")) { renvoyer(item); return; }
    }
    upsertFacturation({ ...item, payee: item.payee || !!statut.paid, pennylaneStatus: statut.paid ? "payée" : "envoyée", pennylaneError: null });
  };

  // Relance manuelle : utile si l'envoi automatique n'a jamais abouti (coupure
  // réseau sur le terrain, etc.) — retrouve le rapport d'origine pour
  // reconstituer les informations nécessaires (montant, TVA...) et retente.
  const handleRetryPennylane = (facturationId, { renvoi = false } = {}) => {
    const item = facturation.find((f) => f.id === facturationId);
    if (!item) return;
    // Renvoi d'une facture déjà dans Pennylane : son brouillon est remplacé.
    if (renvoi && item.pennylaneInvoiceId) {
      const report = reports.find((r) => r.id === item.reportId);
      if (!report || !report.montant) {
        upsertFacturation({ ...item, pennylaneStatus: "erreur", pennylaneError: "Impossible de retrouver le montant du rapport d'origine — vérifiez-le sur le rapport concerné." });
        return;
      }
      const enCours = { ...item, montant: `${report.montant} €`, pennylaneStatus: "envoi", pennylaneError: null };
      upsertFacturation(enCours);
      syncFactureToPennylane(enCours, report, { remplace: item.pennylaneInvoiceId });
      return;
    }
    const report = reports.find((r) => r.id === item.reportId);
    if (!report || !report.montant) {
      upsertFacturation({ ...item, pennylaneStatus: "erreur", pennylaneError: "Impossible de retrouver le montant du rapport d'origine — vérifiez-le sur le rapport concerné." });
      return;
    }
    const itemAvecMontantAJour = { ...item, montant: `${report.montant} €` };
    upsertFacturation(itemAvecMontantAJour);
    syncFactureToPennylane(itemAvecMontantAJour, report);
  };

  // Facture marquée payée par erreur : elle repasse en impayée.
  const handleImpayer = (id) => {
    const item = facturation.find((f) => f.id === id);
    if (!item) return;
    upsertFacturation({ ...item, payee: false, pennylaneStatus: item.pennylaneInvoiceId ? "envoyée" : item.pennylaneStatus });
  };

  const handleDeleteFacturation = (id) => {
    removeFacturation(id);
  };

  // Relance automatique des envois Pennylane qui ont échoué, typiquement à
  // cause d'une coupure réseau sur le terrain. On retente au retour de la
  // connexion et au retour de l'application au premier plan.
  const relanceEnCours = useRef(false);
  const derniereRelance = useRef(0);

  useEffect(() => {
    if (!settings.pennylane?.active) return;

    const relancerEnvoisEchoues = async () => {
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      if (relanceEnCours.current) return;
      // Une tentative par minute au maximum, pour ne pas boucler si Pennylane
      // refuse la facture pour une raison qui n'a rien à voir avec le réseau.
      if (Date.now() - derniereRelance.current < 60000) return;

      const aRelancer = facturation.filter(
        (f) => f.pennylaneStatus === "erreur" && !f.pennylaneInvoiceId && f.reportId && (f.pennylaneTentatives || 0) < 5
      );
      if (aRelancer.length === 0) return;

      relanceEnCours.current = true;
      derniereRelance.current = Date.now();
      for (const item of aRelancer) {
        const report = reports.find((r) => r.id === item.reportId);
        if (!report || !report.montant) continue;
        await syncFactureToPennylane(
          { ...item, montant: `${report.montant} €`, pennylaneTentatives: (item.pennylaneTentatives || 0) + 1 },
          report
        );
      }
      relanceEnCours.current = false;
    };

    const auRetourAuPremierPlan = () => {
      if (document.visibilityState === "visible") relancerEnvoisEchoues();
    };

    window.addEventListener("online", relancerEnvoisEchoues);
    document.addEventListener("visibilitychange", auRetourAuPremierPlan);
    relancerEnvoisEchoues();

    return () => {
      window.removeEventListener("online", relancerEnvoisEchoues);
      document.removeEventListener("visibilitychange", auRetourAuPremierPlan);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facturation, reports, settings.pennylane?.active]);

  /* (Plus utilisé) Marquer une facture « payée » dans Pennylane empêche
     ensuite son rapprochement bancaire : on passe par le rapprochement des
     versements SumUp à la place. */
  // eslint-disable-next-line no-unused-vars
  const reporterPaiementPennylane = async (item) => {
    if (!item?.pennylaneInvoiceId || !item.paiementCB) return;
    try {
      const { data, error } = await invoquerFonction("pennylane-sync", { action: "marquer_payee", payload: { invoiceId: item.pennylaneInvoiceId } });
      if (error || !data?.ok) throw new Error(data?.error || error?.message || "Pennylane injoignable");
      const r = data.result || {};
      upsertFacturation({ ...item, pennylanePaiement: r.brouillon ? "brouillon" : "fait", pennylaneStatus: r.brouillon ? item.pennylaneStatus : "payée" });
    } catch (e) {
      upsertFacturation({ ...item, pennylanePaiement: "erreur", pennylanePaiementErreur: String(e?.message || e).slice(0, 300) });
    }
  };

  // Vérification automatique du statut payé/impayé des factures Pennylane à
  // chaque ouverture de l'onglet Facturation, pour éviter de devoir cliquer
  // manuellement sur 🔄 pour chacune.
  useEffect(() => {
    if (tab !== "facturation" || !settings.pennylane?.active) return;
    const aVerifier = facturation.filter((f) => f.facture && !f.payee && f.pennylaneInvoiceId);
    aVerifier.forEach((item) => { syncPennylaneStatus(item); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  // Crée (ou met à jour) automatiquement un rappel dans Planning pour chaque
  // client sous contrat dont l'échéance d'entretien approche (dans le mois qui
  // précède) ou est dépassée. L'identifiant est stable (basé sur le client et
  // l'année) pour ne jamais créer de doublon d'une vérification à l'autre.
  useEffect(() => {
    clients.forEach((c) => {
      const statut = getEntretienStatus(c, reports);
      if (!statut || !statut.dueDate) return;
      const rappelId = "echeance-" + c.id + "-" + statut.annee;
      const existant = planning.find((p) => p.id === rappelId);

      if (statut.isUrgent && !existant) {
        upsertPlanning({
          id: rappelId,
          date: toLocalISODate(statut.dueDate),
          heure: "—",
          titre: "Entretien contractuel à programmer",
          client: c.nom,
          rappel: true,
          fait: false,
          categorie: "relance",
        });
      } else if (statut.doneThisYear && existant && !existant.fait) {
        upsertPlanning({ ...existant, fait: true });
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clients, reports]);

  const toggleRappel = (id) => {
    const item = planning.find((p) => p.id === id);
    if (item) upsertPlanning({ ...item, rappel: !item.rappel });
  };

  const accueilEl = accueil ? (
    <AccueilBienvenue
      key={accueil.cle}
      prenom={prenomTechnicien}
      planning={planning}
      pret={!dataLoading}
      domicile={{ adresse: settings?.entreprise?.adresse, ville: settings?.entreprise?.codePostalVille }}
      voixDemandee={accueil.voix}
      onFin={() => setAccueil(null)}
    />
  ) : null;

  if (dataLoading) {
    return (
      <>
      {accueilEl}
      <div className="app-loading">
        <style>{css}</style>
        <div className="app-loading-box">
          <div className="brand-mark">TP</div>
          <p>Chargement de vos données...</p>
        </div>
      </div>
      </>
    );
  }

  return (
    <>
    {accueilEl}
    {/* Fond dégradé et micro posés directement sur la page (hors du contenu
        qui défile) : sur iPhone, ils restent ainsi bien fixes pendant le
        défilement, au lieu de glisser avec les cartes. */}
    {createPortal(<div className="fond-degrade" aria-hidden="true" />, document.body)}
    <div className="app">
      <style>{css}</style>

      <header className="mobile-topbar">
        <button className="mobile-menu-btn" onClick={() => setMobileNavOpen(true)} aria-label="Ouvrir le menu">
          <Icon name="menu" size={22} />
        </button>
        <div className="brand">
          <div className="brand-mark">TP</div>
          <div className="brand-name">TECHNI-PAC</div>
        </div>
      </header>

      {mobileNavOpen && <div className="mobile-nav-overlay" onClick={() => setMobileNavOpen(false)} />}

      <aside className={"sidebar" + (mobileNavOpen ? " open" : "")}>
        <div className="brand">
          <div className="brand-mark">TP</div>
          <div>
            <div className="brand-name">TECHNI-PAC</div>
            <div className="brand-sub">Poste de gestion</div>
          </div>
          <button className="mobile-close-btn" onClick={() => setMobileNavOpen(false)} aria-label="Fermer le menu">
            <Icon name="close" size={20} />
          </button>
        </div>
        <nav>
          {nav.map((n) => (
            <button key={n.id} className={"navbtn" + (tab === n.id ? " active" : "")} onClick={() => { allerAOnglet(n.id); setMobileNavOpen(false); }}>
              <Icon name={n.icon} />
              {n.label}
              {n.id === "rappels" && rappelsActifs.length > 0 && <span className="nav-badge">{rappelsActifs.length}</span>}
              {n.id === "devis" && (devisAFaire.length + devisEnCours.length) > 0 && <span className="nav-badge">{devisAFaire.length + devisEnCours.length}</span>}
              {n.id === "facturation" && facturesNonPayees > 0 && <span className="nav-badge">{facturesNonPayees}</span>}
            </button>
          ))}
        </nav>
        <div className="sidebar-foot">
          Données synchronisées en temps réel
          <br />
          <button className="logout-link" onClick={() => supabase.auth.signOut()}>Se déconnecter</button>
        </div>
      </aside>

      <main className="main">
        {tab === "dashboard" && (
          <Dashboard
            clients={clients}
            upcoming={upcoming}
            devisAFaireCount={devisAFaireCount}
            aFacturer={aFacturer}
            planning={planning}
            reports={reports}
            rappelsActifs={rappelsActifs}
            onToggle={togglePlanning}
            onNavigate={allerAOnglet}
            onOpenReport={goToReport}
            settings={settings}
          />
        )}

        {tab === "assistant" && (
          <Assistant
            messages={assistantMessages}
            setMessages={setAssistantMessages}
            actions={assistantActions}
            setActions={setAssistantActions}
            onAppliquerAction={appliquerActionAssistant}
            onMemoire={appliquerMemoireAssistant}
            texteAEnvoyer={assistantTexteAEnvoyer}
            onTexteEnvoye={() => setAssistantTexteAEnvoyer(null)}
            fournisseurs={fournisseurs}
            prenom={String(settings?.technicien?.nom || "").trim().split(/\s+/)[0] || ""}
            settings={settings}
          />
        )}

        {tab === "rapports" && (
          <Rapports
            reports={reports}
            clients={clients}
            settings={settings}
            showForm={showReportForm}
            setShowForm={setShowReportForm}
            reportType={reportType}
            setReportType={setReportType}
            onAdd={handleAddReport}
            onUpdate={handleUpdateReport}
            onValidate={handleValidateReport}
            onDelete={handleDeleteReport}
            onPrint={handlePrint}
            onDemandePrix={(r) => {
              // L'assistant reçoit la consigne et prépare le mail : tout le
              // contenu de « Devis à effectuer » + la machine du rapport.
              setAssistantTexteAEnvoyer({
                id: Date.now(),
                texte: `Prépare une demande de prix fournisseur à partir de mon rapport ${labelType(r.type).toLowerCase()} du ${r.date} chez ${nomAffiche(r.client, clients)} (rapport id ${r.id}). Reprends tout ce que j'ai écrit dans « Devis à effectuer » et les références de la machine.`,
              });
              allerAOnglet("assistant");
            }}
            focusReport={focusReport}
            reportPrefill={reportPrefill}
            onPrefillConsomme={() => setReportPrefill(null)}
            bouteilles={bouteilles}
            mouvementsFluide={mouvementsFluide}
          />
        )}

        {tab === "clients" && (
          <Clients
            fichesDaikin={[...fichesDaikin, ...((settings?.daikin?.fiches || []).filter((x) => !fichesDaikin.some((y) => y.id === x.id)))]}
            clients={clients}
            showForm={showClientForm}
            setShowForm={setShowClientForm}
            onAdd={(c) => upsertClient(c)}
            onUpdate={(c) => upsertClient(c)}
            onDelete={handleDeleteClient}
            reports={reports}
            devisAFaire={devisAFaire}
            devisEnCours={devisEnCours}
            facturation={facturation}
            onOpenReport={goToReport}
            onNavigate={allerAOnglet}
            focusClient={focusClient}
            onDeleteFacturation={handleDeleteFacturation}
            onImpayer={handleImpayer}
            settings={settings}
          />
        )}

        {tab === "planning" && (
          <Planning
            planning={planning}
            clients={clients}
            showForm={showTaskForm}
            setShowForm={setShowTaskForm}
            onAdd={(t) => upsertPlanning(t)}
            onToggle={togglePlanning}
            onToggleRappel={toggleRappel}
            onCreateReport={startReportFromTask}
            onDelete={removePlanning}
            dateDemandee={planningDateDemandee}
          />
        )}

        {tab === "rappels" && (
          <Rappels
            planning={planning}
            clients={clients}
            showForm={showRappelForm}
            setShowForm={setShowRappelForm}
            onAdd={(p) => upsertPlanning(p)}
            onToggle={togglePlanning}
            onToggleRappel={toggleRappel}
            onDelete={removePlanning}
          />
        )}

        {tab === "devis" && (
          <Devis
            clients={clients}
            onAjoutAFaire={(d) => upsertDevisAFaire(d)}
            onAjoutEnCours={(d) => upsertDevisEnCours(d)}
            devisAFaire={devisAFaire}
            devisEnCours={devisEnCours}
            onCreated={(id) => removeDevisAFaire(id)}
            onRelance={(id) => {
              const item = devisEnCours.find((d) => d.id === id);
              if (item) upsertDevisEnCours({ ...item, statut: "relance_faite" });
            }}
            onValide={(id) => removeDevisEnCours(id)}
            onOpenClient={goToClient}
          />
        )}

        {tab === "daikin" && <Daikin settings={settings} saveSettings={saveSettings} clients={clients}
          fichesTable={fichesDaikin} upsertFiche={upsertFicheDaikin} removeFiche={removeFicheDaikin}
          tableChargee={!loadingFichesDaikin} erreurTable={erreurFichesDaikin} />}

        {tab === "fluides" && (
          <FluidesFrigorigenes
            clients={clients}
            reports={reports}
            bouteilles={bouteilles}
            mouvements={mouvementsFluide}
            erreur={erreurBouteilles || erreurMouvementsFluide}
            onSaveBouteille={(b) => upsertBouteille(b)}
            onDeleteBouteille={(id) => removeBouteille(id)}
            onSaveMouvement={(m) => upsertMouvementFluide(m)}
            onDeleteMouvement={(id) => removeMouvementFluide(id)}
          />
        )}

        {tab === "fournisseurs" && (
          <Fournisseurs
            fournisseurs={fournisseurs}
            erreur={erreurFournisseurs}
            onSave={(f) => upsertFournisseur(f)}
            onDelete={(id) => removeFournisseur(id)}
          />
        )}

        {tab === "facturation" && (
          <Facturation
            clients={clients}
            facturation={facturation}
            onFacturer={(id) => {
              const item = facturation.find((f) => f.id === id);
              if (item) upsertFacturation({ ...item, facture: true });
            }}
            onPayer={(id) => {
              const item = facturation.find((f) => f.id === id);
              if (item) upsertFacturation({ ...item, payee: true });
            }}
            onSyncPennylane={actualiserFacturePennylane}
            onRetryPennylane={handleRetryPennylane}
            onDeleteFacturation={handleDeleteFacturation}
            onImpayer={handleImpayer}
            onOpenClient={goToClient}
            reports={reports}
            settings={settings}
            onPayeCB={(id, paiementCB) => {
              const item = facturation.find((f) => f.id === id);
              if (!item) return;
              // Payée dans le logiciel seulement : dans Pennylane, la facture sera
              // soldée par le rapprochement du versement SumUp (voir Facturation).
              upsertFacturation({ ...item, payee: true, paiementCB });
            }}
          />
        )}

        {tab === "parametres" && <Parametres settings={settings} setSettings={saveSettings} loading={loadingSettings} theme={theme} setTheme={setTheme} accent={accent} setAccent={setAccent} oneDrive={oneDrive} onRevoirAccueil={revoirAccueil} nbFichesPennylane={clients.filter((c) => c.pennylaneCustomerId && c.email).length} majFichesPennylane={majFichesPennylane} onMajFichesPennylane={envoyerFichesPennylane} />}
      </main>

      <BandeauNouvelleVersion />
      <BandeauEnvois />

      {tab !== "assistant" && (
        <BoutonMicroFlottant
          onTexte={(texte) => {
            setAssistantTexteAEnvoyer({ texte, id: Date.now() });
            allerAOnglet("assistant");
          }}
          onOuvrir={() => allerAOnglet("assistant")}
        />
      )}

      {pdfPreviewHtml && <PdfPreviewModal html={pdfPreviewHtml} onClose={() => setPdfPreviewHtml(null)} />}

      {correctionPennylane && (
        <ConfirmationModal
          titre="Corriger aussi la facture Pennylane ?"
          onConfirmer={appliquerCorrectionPennylane}
          onAnnuler={() => setCorrectionPennylane(null)}
          libelleConfirmer="Corriger dans Pennylane"
        >
          <p>
            Le montant est passé de <strong>{correctionPennylane.ancienMontant || "—"} €</strong> à{" "}
            <strong>{correctionPennylane.report.montant} €</strong> HT. La ligne de l'onglet Facturation a déjà
            été mise à jour.
          </p>
          <p className="hint">
            La correction n'est possible que si la facture est encore à l'état de brouillon dans Pennylane.
            Si elle a déjà été finalisée, un message vous l'indiquera et il faudra la traiter directement
            dans Pennylane.
          </p>
        </ConfirmationModal>
      )}
    </div>
    </>
  );
}

/* ---------- Dashboard ---------- */
function Dashboard({ clients, upcoming, devisAFaireCount, aFacturer, planning, reports, rappelsActifs, onToggle, onNavigate, onOpenReport, settings }) {
  const todayIso = toLocalISODate(new Date());
  // Jour affiché dans le bandeau et la carte du dessous (aujourd'hui par défaut).
  const [jourChoisi, setJourChoisi] = useState(todayIso);
  const estIntervention = (p) => p.categorie !== "relance" && !estVacances(p);
  // Toutes les interventions du jour choisi, faites ou non (les faites restent
  // affichées, cochées).
  const duJour = planning.filter((p) => estIntervention(p) && couvreJour(p, jourChoisi));
  const restantes = duJour.filter((p) => !p.fait);
  const enVacances = planning.some((p) => estVacances(p) && couvreJour(p, jourChoisi));
  const estAujourdhui = jourChoisi === todayIso;

  const now = new Date();
  const moisEnCours = now.getMonth() + 1;
  const anneeEnCours = now.getFullYear();
  const reportsCeMois = reports.filter((r) => {
    const parts = (r.date || "").split("/");
    if (parts.length !== 3) return false;
    return parseInt(parts[1], 10) === moisEnCours && parseInt(parts[2], 10) === anneeEnCours;
  });
  const countMES = reportsCeMois.filter((r) => r.type === "mise_en_service").length;
  const countEntretien = reportsCeMois.filter((r) => r.type === "entretien").length;
  const countDiagnostic = reportsCeMois.filter((r) => r.type === "diagnostic").length;
  const moisLabelBrut = now.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
  const moisLabel = moisLabelBrut.charAt(0).toUpperCase() + moisLabelBrut.slice(1);

  // En-tête : prénom et initiales du technicien, date du jour.
  const nomTech = String(settings?.technicien?.nom || "").trim();
  const prenom = nomTech.split(/\s+/)[0] || "";
  const initiales = nomTech.split(/\s+/).filter(Boolean).slice(0, 2).map((m) => m[0].toUpperCase()).join("") || "TP";
  const dateLongue = now.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
  const salut = now.getHours() >= 18 ? "Bonsoir" : "Bonjour";

  // Bandeau coulissant : 4 semaines avant, la semaine en cours, 12 semaines
  // après, du lundi au dimanche, avec un point les jours où il y a des
  // interventions (plein s'il en reste à faire).
  const SEMAINES_AVANT = 4, SEMAINES_APRES = 12;
  const lundi = new Date(now);
  lundi.setDate(now.getDate() - ((now.getDay() + 6) % 7) - 7 * SEMAINES_AVANT);
  const semaines = Array.from({ length: SEMAINES_AVANT + 1 + SEMAINES_APRES }, (_, s) => Array.from({ length: 7 }, (_, i) => {
    const d = new Date(lundi);
    d.setDate(lundi.getDate() + s * 7 + i);
    const iso = toLocalISODate(d);
    const interventions = planning.filter((p) => estIntervention(p) && couvreJour(p, iso));
    return {
      iso,
      date: d,
      nom: d.toLocaleDateString("fr-FR", { weekday: "short" }).replace(".", ""),
      num: d.getDate(),
      charge: interventions.length > 0,
      resteAFaire: interventions.some((p) => !p.fait),
      vacances: planning.some((p) => estVacances(p) && couvreJour(p, iso)),
      aujourdhui: iso === todayIso,
    };
  }));
  const bandeauRef = useRef(null);
  const [semaineVisible, setSemaineVisible] = useState(SEMAINES_AVANT);
  // Semaine que le bandeau doit montrer (la semaine en cours au départ).
  const semaineCible = useRef(SEMAINES_AVANT);
  const placementFait = useRef(false);
  // Au premier affichage : la semaine en cours. Sur iPhone, le bandeau peut
  // n'avoir encore aucune largeur à ce moment-là (écran d'accueil par-dessus,
  // mise en page pas finie) : on le place dès qu'il a sa vraie largeur, et on
  // le replace si la largeur change (rotation de l'écran).
  useEffect(() => {
    const el = bandeauRef.current;
    if (!el) return undefined;
    const placer = () => {
      if (!el.clientWidth) return;
      el.scrollLeft = el.clientWidth * semaineCible.current;
      placementFait.current = Math.abs(el.scrollLeft - el.clientWidth * semaineCible.current) < 2;
      if (placementFait.current) setSemaineVisible(semaineCible.current);
    };
    placer();
    const image = requestAnimationFrame(placer);
    const minuteries = [150, 500, 1200].map((ms) => setTimeout(() => { if (!placementFait.current) placer(); }, ms));
    let largeur = el.clientWidth;
    const obs = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => {
      if (el.clientWidth !== largeur) { largeur = el.clientWidth; placer(); }
    }) : null;
    obs?.observe(el);
    return () => { cancelAnimationFrame(image); minuteries.forEach(clearTimeout); obs?.disconnect(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const surDefilement = () => {
    const el = bandeauRef.current;
    // Tant que le bandeau n'est pas placé, un défilement n'est pas un choix.
    if (!el || !el.clientWidth || !placementFait.current) return;
    const n = Math.round(el.scrollLeft / el.clientWidth);
    semaineCible.current = n;
    setSemaineVisible(n);
  };
  const allerSemaine = (n) => {
    const el = bandeauRef.current;
    semaineCible.current = Math.max(0, Math.min(semaines.length - 1, n));
    if (el) el.scrollTo({ left: el.clientWidth * Math.max(0, Math.min(semaines.length - 1, n)), behavior: "smooth" });
  };
  const premierJourVisible = semaines[semaineVisible]?.[3]?.date || now; // jeudi : mois « majoritaire » de la semaine
  const moisBandeauBrut = premierJourVisible.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
  const moisBandeau = moisBandeauBrut.charAt(0).toUpperCase() + moisBandeauBrut.slice(1);

  // Prochaine intervention : aujourd'hui, la première encore à venir et non
  // faite ; un autre jour, la première non faite.
  const heureMin = (p) => (p.heure && p.heure !== "—" ? p.heure : "99:99");
  const triees = [...duJour].sort((a, b) => heureMin(a).localeCompare(heureMin(b)));
  const restantesTriees = triees.filter((p) => !p.fait);
  const maintenant = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const prochaine = (estAujourdhui ? restantesTriees.find((p) => heureMin(p) >= maintenant) : null) || restantesTriees[0] || null;
  const dateChoisie = new Date(jourChoisi + "T12:00:00");
  const demainIso = toLocalISODate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
  const libelleJourBrut = estAujourdhui ? "Aujourd'hui" : jourChoisi === demainIso ? "Demain" : dateChoisie.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
  const libelleJour = libelleJourBrut.charAt(0).toUpperCase() + libelleJourBrut.slice(1);
  const nbFaites = duJour.length - restantes.length;
  const ficheProchaine = prochaine ? clients.find((c) => c.nom === prochaine.client) : null;
  const adresseProchaine = prochaine ? ((prochaine.adresse && prochaine.adresse.trim()) || ficheProchaine?.adresse || "") : "";

  // Météo du jour choisi (domicile), pour les 7 prochains jours seulement.
  const [meteo, setMeteo] = useState(null);
  const ecartJours = Math.round((new Date(jourChoisi + "T12:00:00") - new Date(todayIso + "T12:00:00")) / 86400000);
  useEffect(() => {
    let actif = true;
    setMeteo(null);
    if (ecartJours < 0 || ecartJours > 7) return undefined;
    chargerMeteo(jourChoisi, "domicile", { adresse: settings?.entreprise?.adresse, ville: settings?.entreprise?.codePostalVille })
      .then((m) => { if (actif) setMeteo(m); })
      .catch(() => {});
    return () => { actif = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jourChoisi]);

  const raccourcis = [
    { onglet: "planning", label: "Planning", icone: "calendar", ton: "acc" },
    { onglet: "clients", label: "Clients", icone: "users", ton: "acc2" },
    { onglet: "rapports", label: "Rapport", icone: "report", ton: "acc" },
    { onglet: "devis", label: "Devis", icone: "quote", ton: "orange" },
  ];
  const compteurs = [
    { valeur: upcoming, label: "Interventions cette semaine", onglet: "planning", ton: "acc" },
    { valeur: devisAFaireCount, label: "Devis à faire", onglet: "devis", ton: "acc" },
    { valeur: aFacturer, label: "À facturer", onglet: "facturation", ton: "orange" },
    { valeur: rappelsActifs.length, label: "Rappels actifs", onglet: "rappels", ton: "orange" },
  ];

  return (
    <div className="sig-dashboard">
      <header className="sig-entete">
        <div className="sig-avatar"><span>{initiales}</span></div>
        <div className="grow">
          <div className="sig-date">{dateLongue.charAt(0).toUpperCase() + dateLongue.slice(1)}</div>
          <h1 className="sig-salut">{salut}{prenom ? ` ${prenom}` : ""}</h1>
        </div>
      </header>

      <div className="sig-bandeau-tete">
        <span className="sig-bandeau-mois">{moisBandeau}</span>
        <span className="sig-bandeau-nav">
          {(semaineVisible !== SEMAINES_AVANT || !estAujourdhui) && (
            <button type="button" className="sig-lien" onClick={() => { setJourChoisi(todayIso); allerSemaine(SEMAINES_AVANT); }}>Aujourd'hui</button>
          )}
          <button type="button" className="sig-fleche" aria-label="Semaine précédente" onClick={() => allerSemaine(semaineVisible - 1)} disabled={semaineVisible === 0}><Icon name="chevronLeft" size={18} /></button>
          <button type="button" className="sig-fleche" aria-label="Semaine suivante" onClick={() => allerSemaine(semaineVisible + 1)} disabled={semaineVisible === semaines.length - 1}><Icon name="chevronRight" size={18} /></button>
        </span>
      </div>
      <div className="sig-semaines" ref={bandeauRef} onScroll={surDefilement}>
        {semaines.map((semaine, s) => (
          <div className="sig-semaine" role="list" key={s}>
            {semaine.map((j) => (
              <button
                key={j.iso}
                type="button"
                role="listitem"
                className={"sig-jour" + (j.iso === jourChoisi ? " actif" : "") + (j.aujourdhui ? " aujourdhui" : "") + (j.vacances ? " vacances" : "")}
                onClick={() => setJourChoisi(j.iso)}
                aria-label={`${j.nom} ${j.num}${j.charge ? ", interventions prévues" : ""}`}
                aria-pressed={j.iso === jourChoisi}
              >
                <span className="sig-jour-nom">{j.nom}</span>
                <span className="sig-jour-num">{j.num}</span>
                <span className={"sig-jour-point" + (j.resteAFaire ? " plein" : j.charge ? " fait" : "")} />
              </button>
            ))}
          </div>
        ))}
      </div>

      <section className="sig-hero">
        <span className="sig-hero-cercle grand" aria-hidden="true" />
        <span className="sig-hero-cercle petit" aria-hidden="true" />
        <div className="sig-hero-haut">
          <span className="sig-hero-titre">{libelleJour}</span>
          {meteo && (
            <span className="sig-meteo">{meteo.icone} {meteo.matin}° / {meteo.apresMidi}°</span>
          )}
        </div>
        <div className="sig-hero-nombre">
          {enVacances && duJour.length === 0 ? "En vacances 🌴" : duJour.length === 0 ? "Aucune intervention" : `${duJour.length} intervention${duJour.length > 1 ? "s" : ""}`}
        </div>
        {duJour.length > 0 && nbFaites > 0 && (
          <div className="sig-hero-etat">
            <Icon name="check" size={15} /> {nbFaites === duJour.length ? (duJour.length > 1 ? "Toutes effectuées" : "Effectuée") : `${nbFaites} effectuée${nbFaites > 1 ? "s" : ""} sur ${duJour.length}`}
          </div>
        )}
        {prochaine && (
          <div className="sig-prochaine">
            <button type="button" className="sig-prochaine-texte" onClick={() => onNavigate("planning", { date: jourChoisi })}>
              <span className="sig-prochaine-quand">{estAujourdhui && heureMin(prochaine) !== "99:99" && heureMin(prochaine) >= maintenant ? "Prochaine" : estAujourdhui ? "Au programme" : "Première"}{prochaine.heure && prochaine.heure !== "—" ? ` · ${prochaine.heure.replace(":", "h")}` : ""}</span>
              <span className="sig-prochaine-titre">{prochaine.titre}</span>
              <span className="sig-prochaine-client">{nomAffiche(prochaine.client, clients)}</span>
            </button>
            {adresseProchaine && (
              <a className="sig-itineraire" href={lienNavigation(adresseProchaine)} target="_blank" rel="noopener noreferrer" aria-label="Itinéraire">
                <Icon name="navigation" size={20} />
              </a>
            )}
          </div>
        )}
      </section>

      <div className="sig-raccourcis">
        {raccourcis.map((r) => (
          <button key={r.onglet} type="button" className="sig-raccourci" onClick={() => onNavigate(r.onglet)}>
            <span className={"sig-raccourci-icone ton-" + r.ton}><Icon name={r.icone} size={22} /></span>
            <span className="sig-raccourci-label">{r.label}</span>
          </button>
        ))}
      </div>

      <div className="sig-compteurs">
        {compteurs.map((c) => (
          <button key={c.label} type="button" className="sig-compteur" onClick={() => onNavigate(c.onglet)}>
            <span className={"sig-compteur-valeur ton-" + c.ton}>{c.valeur}</span>
            <span className="sig-compteur-label">{c.label}</span>
          </button>
        ))}
      </div>

      <section className="card">
        <div className="sig-carte-tete"><h3>{estAujourdhui ? "Programme du jour" : `Programme — ${libelleJourBrut}`}</h3><button type="button" className="sig-lien" onClick={() => onNavigate("planning", { date: jourChoisi })}>Tout voir</button></div>
        {triees.length === 0 && <p className="empty">{estAujourdhui ? "Aucune intervention prévue aujourd'hui." : "Aucune intervention prévue ce jour-là."}</p>}
        <ul className="sig-frise">
          {triees.map((p) => (
            <li key={p.id} className={"sig-frise-item" + (prochaine && p.id === prochaine.id ? " actif" : "") + (p.fait ? " fait" : "")}>
              <button
                type="button"
                className="sig-frise-point"
                onClick={() => onToggle(p.id)}
                aria-label={p.fait ? "Effectuée — toucher pour annuler" : "Marquer comme effectuée"}
                title={p.fait ? "Effectuée" : "Marquer comme effectuée"}
              >
                {p.fait && <Icon name="check" size={11} />}
              </button>
              <button type="button" className="sig-frise-texte" onClick={() => onNavigate("planning", { date: jourChoisi })}>
                <span className="sig-frise-heure">{p.heure && p.heure !== "—" ? p.heure.replace(":", "h") : "Dans la journée"}{p.duree ? ` · ${p.duree}` : ""}</span>
                <span className="sig-frise-titre">{p.titre}</span>
                <span className="sig-frise-client">{nomAffiche(p.client, clients)}</span>
              </button>
              {p.rappel && <span className="pill pill-warm"><Icon name="bell" size={13} /> rappel</span>}
            </li>
          ))}
        </ul>
      </section>

      <section className="card">
        <h3>Récapitulatif de {moisLabel}</h3>
        <div className="monthly-recap-grid">
          <div className="monthly-recap-item">
            <div className="monthly-recap-value">{countMES}</div>
            <div className="monthly-recap-label">Mise{countMES > 1 ? "s" : ""} en service</div>
          </div>
          <div className="monthly-recap-item">
            <div className="monthly-recap-value">{countEntretien}</div>
            <div className="monthly-recap-label">Entretien{countEntretien > 1 ? "s" : ""}</div>
          </div>
          <div className="monthly-recap-item">
            <div className="monthly-recap-value">{countDiagnostic}</div>
            <div className="monthly-recap-label">Dépannage{countDiagnostic > 1 ? "s" : ""}</div>
          </div>
        </div>
      </section>

      <section className="card">
          <h3>Derniers rapports</h3>
          <ul className="list">
            {reports.slice(0, 4).map((r) => (
              <li key={r.id} className="row clickable" onClick={() => onOpenReport(r.id)} title="Ouvrir le rapport">
                <div>
                  <div className="row-title">{nomAffiche(r.client, clients)}</div>
                  <div className="row-sub">{labelType(r.type)} · {r.date}</div>
                </div>
                <span className={"pill " + typePillClass(r.type)}>{shortType(r.type)}</span>
              </li>
            ))}
          </ul>
        </section>

      <section className="card">
        <h3>Rappels actifs</h3>
        {rappelsActifs.length === 0 && <p className="empty">Aucun rappel actif.</p>}
        <ul className="list">
          {rappelsActifs.map((p) => (
            <li key={p.id} className="row clickable" onClick={() => onNavigate("rappels")} title="Voir dans les rappels">
              <button className="check-circle" onClick={(e) => { e.stopPropagation(); onToggle(p.id); }}></button>
              <div className="grow">
                <div className="row-title">{p.titre}</div>
                <div className="row-sub">{nomAffiche(p.client, clients)} · {p.date.split("-").reverse().join("/")} {p.heure !== "—" ? `à ${p.heure}` : ""}</div>
              </div>
              <span className="pill pill-warm"><Icon name="bell" size={13} /> rappel</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function guessReportType(titre) {
  const t = (titre || "").toLowerCase();
  if (t.includes("entretien")) return "entretien";
  if (t.includes("diagnostic") || t.includes("panne") || t.includes("dépannage") || t.includes("depannage") || t.includes("réparation") || t.includes("reparation")) return "diagnostic";
  return "mise_en_service";
}

function labelType(t) {
  return t === "mise_en_service" ? "Mise en service" : t === "entretien" ? "Entretien" : "Diagnostic / dépannage";
}
function shortType(t) {
  return t === "mise_en_service" ? "MES" : t === "entretien" ? "Entretien" : "Diag.";
}
function typePillClass(t) {
  return t === "mise_en_service" ? "pill-cold" : t === "entretien" ? "pill-ok" : "pill-warm";
}

/* Appel d'une fonction Supabase avec un jeton de connexion à jour.
   Sur iPhone, quand l'appli dort en arrière-plan (ou est rouverte par Siri),
   le jeton de connexion (valable une heure) peut avoir expiré sans avoir été
   renouvelé : la première demande échouait alors avec « Invalid JWT », la
   suivante passait. On renouvelle le jeton s'il arrive à échéance, et en cas
   de refus (401) on le renouvelle et on réessaie une fois — sans risque de
   doublon : une demande refusée n'a rien exécuté. */
async function jetonAJour() {
  try {
    const { data } = await supabase.auth.getSession();
    const s = data?.session;
    if (s?.expires_at && s.expires_at * 1000 - Date.now() < 2 * 60 * 1000) await supabase.auth.refreshSession();
  } catch (_e) { /* on tente l'appel quand même */ }
}

async function invoquerFonction(nom, body) {
  await jetonAJour();
  let reponse = await supabase.functions.invoke(nom, { body });
  if (reponse.error?.context?.status === 401) {
    try { await supabase.auth.refreshSession(); } catch (_e) { /* ignoré */ }
    reponse = await supabase.functions.invoke(nom, { body });
  }
  return reponse;
}

/* ---------- Assistant IA ----------
   L'onglet Assistant envoie la conversation à la fonction Supabase
   "assistant" (voir supabase/functions/assistant), qui interroge Claude et
   lui donne accès aux données du logiciel. Les créations et modifications
   reviennent sous forme de propositions, enregistrées seulement après
   validation (bouton ou réponse « oui »). */

const numeroLisibleApp = (n) => (/^0\d{9}$/.test(String(n)) ? String(n).replace(/(\d{2})(?=\d)/g, "$1 ") : String(n || ""));

// Réveil des fonctions Supabase dès qu'on commence à parler : quand elles
// dorment, le premier appel perd une à deux secondes à démarrer. Pendant que
// l'utilisateur dicte, on les réveille (au plus une fois par minute).
let dernierReveil = 0;
function reveillerAssistant() {
  if (Date.now() - dernierReveil < 60000) return;
  dernierReveil = Date.now();
  invoquerFonction("assistant", { ping: true }).catch(() => {});
  if (voixGoogleChoisie() && !voixGoogleIndisponible) invoquerFonction("voix", { ping: true }).catch(() => {});
}

async function appelerAssistant(messages) {
  const { data, error } = await invoquerFonction("assistant", { messages });
  if (error) {
    let detail = error.message;
    try {
      if (error.context && typeof error.context.json === "function") {
        if (error.context.status === 404) {
          detail = "La fonction « assistant » n'est pas encore déployée dans Supabase.";
        } else {
          const body = await error.context.json();
          if (body?.error) detail = body.error;
        }
      }
    } catch (_e) {
      // Corps illisible : on garde le message générique.
    }
    if (error.name === "FunctionsFetchError") detail = "Impossible de joindre l'assistant : vérifie la connexion internet.";
    throw new Error(detail || "Erreur de connexion à l'assistant.");
  }
  if (!data?.ok) throw new Error(data?.error || "Réponse inattendue de l'assistant.");
  return data;
}

// Exécute côté serveur une action validée (envoi d'un e-mail).
async function appelerAssistantExecution(action) {
  return appelerAssistantCorps({ executer: action });
}

async function appelerAssistantCorps(corps) {
  const { data, error } = await invoquerFonction("assistant", corps);
  if (error) {
    let detail = error.message;
    try {
      if (error.context && typeof error.context.json === "function") {
        const body = await error.context.json();
        if (body?.error) detail = body.error;
      }
    } catch (_e) { /* message générique */ }
    throw new Error(detail || "Envoi impossible.");
  }
  if (!data?.ok) throw new Error(data?.error || "Envoi impossible.");
  return data;
}

const ASSISTANT_VOIX_KEY = "techni-pac-assistant-voix";

function voixActiveEnregistree() {
  try {
    return localStorage.getItem(ASSISTANT_VOIX_KEY) !== "false";
  } catch (e) {
    return true;
  }
}

// Texte prêt à être lu : sans symboles de mise en forme, et avec des heures
// prononcées naturellement (« 14h30 » plutôt que « 14 h 30 min »).
// Texte d'une bulle de l'assistant : « **mot** » en gras, « - » en puces
// propres (au lieu des astérisques bruts).
function TexteBulle({ texte }) {
  const lignes = String(texte || "").split("\n");
  const enLigne = (l, k) => l.split(/(\*\*[^*]+\*\*)/g).map((m, i) => (/^\*\*[^*]+\*\*$/.test(m) ? <strong key={k + "-" + i}>{m.slice(2, -2)}</strong> : m));
  return lignes.map((l, i) => {
    const puce = /^\s*[-•]\s+/.test(l);
    const contenu = enLigne(puce ? l.replace(/^\s*[-•]\s+/, "") : l, i);
    return (
      <React.Fragment key={i}>
        {puce ? <span className="bulle-puce">• {contenu}</span> : contenu}
        {i < lignes.length - 1 && !puce && "\n"}
      </React.Fragment>
    );
  });
}

function textepourVoix(texte) {
  return String(texte || "")
    .replace(/[*_#`>]/g, "")
    .replace(/^\s*[-•]\s*/gm, "")
    .replace(/(\d{1,2})h(\d{2})/g, "$1 heures $2")
    .replace(/(\d{1,2})h\b/g, "$1 heures")
    .replace(/€/g, " euros")
    .replace(/\bHT\b/g, "hors taxes")
    .replace(/\n+/g, ". ");
}

// Voix choisie dans Paramètres → Apparence (par appareil). Sans choix, on
// prend de préférence une voix « améliorée » ou « premium » de l'iPhone,
// bien plus naturelle que les voix de base.
const CLE_VOIX_CHOISIE = "techni-pac-voix";
const VOIX_DE_QUALITE = /premium|enhanced|améliorée|amélioré|neural|natural|siri/i;

function voixFrancaises() {
  return (window.speechSynthesis?.getVoices() || []).filter((v) => (v.lang || "").toLowerCase().startsWith("fr"));
}

function choisirVoixFrancaise() {
  const voix = voixFrancaises();
  if (voix.length === 0) return null;
  let choisie = "";
  try { choisie = localStorage.getItem(CLE_VOIX_CHOISIE) || ""; } catch (_e) { /* ignoré */ }
  if (choisie) {
    const v = voix.find((x) => x.voiceURI === choisie || x.name === choisie);
    if (v) return v;
  }
  const deQualite = voix.filter((x) => VOIX_DE_QUALITE.test(x.name) || VOIX_DE_QUALITE.test(x.voiceURI || ""));
  if (deQualite.length > 0) return deQualite.find((x) => x.lang === "fr-FR") || deQualite[0];
  const preferees = ["Amélie", "Audrey", "Thomas", "Google français", "Denise", "Henri", "Marie"];
  for (const nom of preferees) {
    const v = voix.find((x) => x.name.includes(nom));
    if (v) return v;
  }
  return voix.find((v) => v.lang === "fr-FR") || voix[0];
}

const REPONSE_OUI = /^(oui|ouais|ok|okay|d'accord|je valide|valide|valider|vas-y|vas y|go|confirme|confirmer|c'est bon|parfait|exact|c'est ça|yes|tu peux y aller|enregistre|enregistre-le)\b/i;
// « Envoie » n'est une validation que s'il constitue toute la réponse :
// « envoie un mail à Julien » est une nouvelle demande, pas un oui.
const REPONSE_ENVOI = /^(oui,? )?(envoie|envoies|envoyer|envoie-le|envoie-la|envoie le|envoie la|tu peux envoyer|tu peux l'envoyer|tu peux l'envoyer maintenant|envoie maintenant)$/i;
const estUnOui = (t) => REPONSE_OUI.test(t) || REPONSE_ENVOI.test(t);
const REPONSE_NON = /^(non|annule|annuler|laisse tomber|stop|pas maintenant)\b/i;

// Réponse à une proposition en attente, quelle que soit la tournure :
// « oui », « oui vas-y tu peux le faire », « oui, c'est un dépannage »,
// « non, mets plutôt jeudi ». sens = oui / non / null ; reste = la suite de
// la phrase une fois retirés les mots de confirmation.
const DEBUT_OUI = /^(oui|ouais|ouai|ok|okay|d'accord|daccord|je valide|valide|valider|validé|vas-y|vas y|go|confirme|confirmer|confirmé|c'est bon|c'est parfait|parfait|exact|exactement|c'est ça|yes|tu peux y aller|tu peux le faire|tu peux valider|tu peux enregistrer|enregistre|enregistre-le|nickel|impeccable|carrément|bien sûr|absolument|top|super|envoie-le|envoie-la|envoie le|envoie la|envoie|tu peux l'envoyer|tu peux envoyer)(?![\p{L}'-])/u;
const DEBUT_NON = /^(non|annule|annuler|laisse tomber|pas maintenant|surtout pas|attends|attend)(?![\p{L}'-])/u;
const REMPLISSAGE = /^(oui|ouais|ouai|ok|okay|d'accord|daccord|vas-y|vas y|go|c'est bon|c'est parfait|parfait|nickel|impeccable|merci|merci beaucoup|s'il te plaît|s'il te plait|stp|je valide|valide|validé|valider|confirme|confirmé|tu peux y aller|tu peux le faire|tu peux valider|tu peux l'enregistrer|tu peux enregistrer|tu peux l'envoyer|tu peux envoyer|envoie-le|envoie-la|envoie|enregistre-le|enregistre|c'est ça|exact|exactement|bien sûr|carrément|absolument|super|top|génial|non|annule|annuler|laisse tomber|et|alors|donc|du coup|le mail|le e-mail|l'e-mail|l'email|le message|le rapport|le brouillon|ce mail|ce message|maintenant|les deux|tout)(?![\p{L}'-])[\s,.!;:?-]*/u;

function analyserConfirmation(texte) {
  const t = String(texte || "").toLowerCase().replace(/[’‘]/g, "'").replace(/^[\s,.!;:?-]+/, "").trim();
  const sansPonctuation = t.replace(/[.!?,]+$/, "");
  const sens = DEBUT_OUI.test(t) || estUnOui(sansPonctuation) ? "oui" : DEBUT_NON.test(t) ? "non" : REPONSE_NON.test(sansPonctuation) ? "non" : null;
  if (!sens) return { sens: null, reste: t };
  let reste = t;
  for (let i = 0; i < 12; i++) {
    const m = reste.match(REMPLISSAGE);
    if (!m || m[0].length === 0) break;
    reste = reste.slice(m[0].length).replace(/^[\s,.!;:?-]+/, "");
  }
  // « oui mais à 15h », « ok attends » : il reste des mots, donc ce n'est
  // jamais un oui simple (correction ou nouvelle demande).
  return { sens, reste: reste.replace(/[.!?,\s]+$/, "").trim() };
}

// Fin de conversation : l'utilisateur conclut, ou l'assistant prend congé.
const FIN_UTILISATEUR = /^(merci|merci beaucoup|merci bien|c'est tout|ce sera tout|rien d'autre|non merci|non c'est bon|non c'est tout|au revoir|à plus|a plus|à tout à l'heure|bonne (soirée|journée|nuit|fin de journée)|ok merci|parfait merci|super merci|top merci|nickel merci)(?![\p{L}'-])/u;
const AU_REVOIR_ASSISTANT = /(bonne (soirée|journée|nuit|fin de journée|route|continuation)|à (plus tard|bientôt|demain|tout à l'heure)|au revoir)\s*[!.]*\s*$/i;
function estFinDeConversation(question, reponse) {
  const q = String(question || "").toLowerCase().replace(/[’‘]/g, "'").trim();
  const courte = q.split(/\s+/).length <= 8;
  return (courte && FIN_UTILISATEUR.test(q)) || AU_REVOIR_ASSISTANT.test(String(reponse || "").trim());
}

// Deux propositions de planning pour le même créneau : la nouvelle remplace
// l'ancienne (l'assistant a corrigé sa proposition, pas ajouté une tâche).
function memeCreneau(a, b) {
  // L'assistant indique lui-même la proposition qu'il corrige.
  if (b.remplace && b.remplace === a.id) return true;
  // Un nouveau brouillon d'e-mail au même destinataire remplace l'ancien
  // (sinon un « oui » enverrait les deux).
  // Deux mails au même destinataire ; un mail fournisseur sans destinataire
  // encore choisi n'en remplace pas un autre.
  if (a.type === "email" && b.type === "email") return !!a.item?.a && String(a.item.a).toLowerCase() === String(b.item?.a || "").toLowerCase();
  // Même suppression, même rangement de pièce jointe : pas de doublon.
  if (a.type === "suppression" && b.type === "suppression") return a.item?.table === b.item?.table && a.item?.id === b.item?.id;
  if (a.type === "classer_pj" && b.type === "classer_pj") return a.item?.email_id === b.item?.email_id && a.item?.piece_jointe_id === b.item?.piece_jointe_id;
  if (a.type !== "planning" || b.type !== "planning") return false;
  const x = a.item || {}, y = b.item || {};
  const heureReelle = (h) => /^\d{2}:\d{2}$/.test(String(h || ""));
  // Sinon, seulement un doublon évident : même client, même jour, même heure.
  return !!x.date && x.date === y.date && !!x.client && x.client === y.client && heureReelle(x.heure) && x.heure === y.heure;
}

// « Oui, et ajoute aussi… » : la suite est une demande en plus (on valide
// d'abord). « Oui, c'est un dépannage » : c'est une correction (l'assistant
// refait sa proposition, qu'il faudra valider).
const SUITE_EN_PLUS = /^(et|ajoute|rajoute|aussi|puis|ensuite|après|apres|crée|cree|mets aussi|envoie|appelle|programme|note)(?![\p{L}'-])/u;

/* ---------- Voix naturelle Google (fonction Supabase « voix ») ----------
   Le texte part à la fonction « voix », qui renvoie un MP3 lu par une voix
   Google Chirp 3 HD. Un seul lecteur audio sert à tout : l'iPhone l'autorise
   à jouer une fois qu'il a été « réveillé » pendant un appui sur l'écran.
   Si la voix Google échoue, la voix de l'iPhone prend le relais. */
const CLE_VOIX_GOOGLE = "techni-pac-voix-google";
const VOIX_GOOGLE = [
  { id: "Charon", label: "Charon — homme, posé" },
  { id: "Orus", label: "Orus — homme, assuré" },
  { id: "Iapetus", label: "Iapetus — homme, clair" },
  { id: "Algieba", label: "Algieba — homme, doux" },
  { id: "Aoede", label: "Aoede — femme, chaleureuse" },
  { id: "Kore", label: "Kore — femme, nette" },
  { id: "Leda", label: "Leda — femme, jeune" },
  { id: "Despina", label: "Despina — femme, douce" },
];
// "" = voix Google désactivée ; par défaut : Charon.
function voixGoogleChoisie() {
  let v = null;
  try { v = localStorage.getItem(CLE_VOIX_GOOGLE); } catch (_e) { /* ignoré */ }
  if (v === null) return "Charon";
  return /^[A-Za-z]{2,30}$/.test(v) ? v : "";
}
// Clé absente ou refusée, fonction pas encore déployée : on n'insiste pas
// pendant cette session (pas d'attente inutile avant chaque lecture).
let voixGoogleIndisponible = false;
let lecteurAudio = null;
let lecteurAudioDebloque = false;
const sonsEnCache = new Map();

/* --- Volume régulier ---
   La voix Google (générée par IA) ne parle pas toujours aussi fort d'une
   demande à l'autre : la première phrase, fabriquée à part pour répondre plus
   vite, pouvait sortir plus fort ou plus faible que la suite. L'iPhone ne
   laissant pas une page régler le volume d'un son, chaque morceau est remis
   au même niveau ici (décodé, ajusté, réécrit en WAV) avant d'être joué. */
const sonsNormalises = new Map(); // son MP3 (base64) → adresse du son égalisé
const NIVEAU_VOIX = 0.12;         // niveau moyen visé pendant la parole (≈ −18 dB)
let contexteAudioDecodage = null;

function decoderMp3(octets) {
  const Ctx = typeof window !== "undefined" && (window.AudioContext || window.webkitAudioContext);
  if (!Ctx) return Promise.reject(new Error("Web Audio indisponible"));
  if (!contexteAudioDecodage) contexteAudioDecodage = new Ctx();
  return new Promise((ok, ko) => {
    try {
      const p = contexteAudioDecodage.decodeAudioData(octets, ok, ko);
      if (p && p.then) p.then(ok, ko);
    } catch (e) { ko(e); }
  });
}

function wavDepuisEchantillons(ech, frequence) {
  const n = ech.length;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const ecrire = (o, t) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  ecrire(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); ecrire(8, "WAVE"); ecrire(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, frequence, true); v.setUint32(28, frequence * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  ecrire(36, "data"); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, ech[i])) * 0x7fff, true);
  return new Blob([buf], { type: "audio/wav" });
}

// Niveau moyen de la parole (les silences ne comptent pas), puis gain pour
// atteindre NIVEAU_VOIX, sans jamais saturer.
async function egaliserSon(b64) {
  const binaire = atob(b64);
  const octets = new Uint8Array(binaire.length);
  for (let i = 0; i < binaire.length; i++) octets[i] = binaire.charCodeAt(i);
  const audio = await decoderMp3(octets.buffer);
  const ech = new Float32Array(audio.getChannelData(0));
  const fenetre = Math.max(1, Math.round(audio.sampleRate * 0.05));
  let somme = 0, nb = 0, crete = 0;
  for (let debut = 0; debut < ech.length; debut += fenetre) {
    let e = 0;
    const fin = Math.min(ech.length, debut + fenetre);
    for (let i = debut; i < fin; i++) { e += ech[i] * ech[i]; if (Math.abs(ech[i]) > crete) crete = Math.abs(ech[i]); }
    const rms = Math.sqrt(e / (fin - debut));
    if (rms > 0.01) { somme += e; nb += fin - debut; }
  }
  if (!nb || !crete) return null;
  let gain = NIVEAU_VOIX / Math.sqrt(somme / nb);
  gain = Math.max(0.3, Math.min(6, gain));
  if (crete * gain > 0.98) gain = 0.98 / crete;
  if (Math.abs(gain - 1) < 0.04) return null; // déjà au bon niveau
  for (let i = 0; i < ech.length; i++) ech[i] *= gain;
  return URL.createObjectURL(wavDepuisEchantillons(ech, audio.sampleRate));
}

// Prépare la version égalisée (au plus ~0,6 s d'attente ; sinon le son
// d'origine est joué, rien n'est bloqué).
function preparerSonEgalise(b64) {
  if (sonsNormalises.has(b64)) return Promise.resolve();
  const travail = egaliserSon(b64).then((url) => { sonsNormalises.set(b64, url || null); }).catch(() => { sonsNormalises.set(b64, null); });
  return Promise.race([travail, new Promise((ok) => setTimeout(ok, 600))]);
}

function lecteur() {
  if (!lecteurAudio && typeof Audio !== "undefined") {
    lecteurAudio = new Audio();
    lecteurAudio.preload = "auto";
    lecteurAudio.setAttribute("playsinline", "");
  }
  return lecteurAudio;
}

// Un court silence (WAV fabriqué ici) joué pendant l'appui débloque le lecteur.
function silenceWav() {
  const n = 800;
  const buf = new ArrayBuffer(44 + n);
  const v = new DataView(buf);
  const ecrire = (o, t) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  ecrire(0, "RIFF"); v.setUint32(4, 36 + n, true); ecrire(8, "WAVE"); ecrire(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 8000, true); v.setUint32(28, 8000, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true);
  ecrire(36, "data"); v.setUint32(40, n, true);
  for (let i = 0; i < n; i++) v.setUint8(44 + i, 128);
  let bin = ""; new Uint8Array(buf).forEach((b) => { bin += String.fromCharCode(b); });
  return "data:audio/wav;base64," + btoa(bin);
}

function debloquerAudio() {
  if (lecteurAudioDebloque) return;
  const el = lecteur();
  if (!el) return;
  try {
    el.src = silenceWav();
    const p = el.play();
    if (p && p.then) p.then(() => { lecteurAudioDebloque = true; }).catch(() => {});
  } catch (_e) { /* ignoré */ }
}

const cleSon = (texte, voix) => voix + "|" + texte;
function sonEnCache(texte, voix) { return sonsEnCache.get(cleSon(texte, voix)) || null; }

async function syntheseGoogle(texte, voix) {
  const enCache = sonEnCache(texte, voix);
  if (enCache) return enCache;
  const { data, error } = await invoquerFonction("voix", { texte, voix });
  if (error || !data?.ok || !data?.audio) {
    let code = data?.code || "";
    try {
      if (error?.context?.status === 404) code = "absente";
      else if (error?.context && typeof error.context.json === "function") code = (await error.context.json())?.code || code;
    } catch (_e) { /* corps illisible */ }
    if (["cle_manquante", "cle_refusee", "absente"].includes(code)) voixGoogleIndisponible = true;
    throw new Error(code || "voix indisponible");
  }
  sonsEnCache.set(cleSon(texte, voix), data.audio);
  if (sonsEnCache.size > 12) {
    const ancien = sonsEnCache.keys().next().value;
    const url = sonsNormalises.get(sonsEnCache.get(ancien));
    if (url) setTimeout(() => URL.revokeObjectURL(url), 60000);
    sonsNormalises.delete(sonsEnCache.get(ancien));
    sonsEnCache.delete(ancien);
  }
  await preparerSonEgalise(data.audio);
  return data.audio;
}

// Joue un MP3 (base64). onRefus : l'iPhone a bloqué le son (pas d'appui).
let numeroSon = 0;
function jouerAudio(b64, { onDemarre, onFin, onRefus } = {}) {
  const el = lecteur();
  if (!el) { onRefus?.(); return; }
  const monSon = ++numeroSon;
  let fini = false;
  let filet = null;
  const finir = () => {
    if (fini) return;
    fini = true;
    clearTimeout(filet);
    if (monSon === numeroSon) { el.onended = null; el.onerror = null; el.onloadedmetadata = null; }
    onFin?.();
  };
  el.onended = finir;
  el.onerror = finir;
  // Filet de sécurité : si l'iPhone ne signale pas la fin (son interrompu,
  // écran verrouillé), la conversation ne reste pas bloquée.
  const armerFilet = (secondes) => { clearTimeout(filet); filet = setTimeout(finir, Math.max(4, secondes + 3) * 1000); };
  el.onloadedmetadata = () => { if (Number.isFinite(el.duration)) armerFilet(el.duration); };
  armerFilet(b64.length / 4000); // ~ durée d'un MP3 Google, en attendant la vraie
  // Version au niveau régulier si elle est prête, sinon le son d'origine.
  el.src = sonsNormalises.get(b64) || "data:audio/mpeg;base64," + b64;
  try {
    const p = el.play();
    if (p && p.then) {
      p.then(() => { lecteurAudioDebloque = true; onDemarre?.(); })
        .catch((e) => {
          clearTimeout(filet);
          // Ne pas toucher au lecteur s'il sert déjà à un autre son.
          if (monSon === numeroSon) { el.onended = null; el.onerror = null; el.onloadedmetadata = null; }
          if (fini) return;
          fini = true;
          if (e?.name === "NotAllowedError") onRefus?.(); else onFin?.();
        });
    } else onDemarre?.();
  } catch (_e) { clearTimeout(filet); onRefus?.(); }
}

/* ---------- Lecture à voix haute ----------
   Les navigateurs (Safari sur iPhone surtout, mais aussi Chrome) refusent de
   parler tant que la synthèse vocale n'a pas été lancée une première fois
   pendant un geste de l'utilisateur. La réponse de l'assistant arrivant
   plusieurs secondes après l'appui, on « réveille » la voix au moment du
   geste avec une phrase muette, et on recommence à chaque geste tant que le
   navigateur n'a pas confirmé qu'elle a bien démarré. */
let syntheseVocaleDebloquee = false;
// Références conservées pendant la lecture : sans cela, Chrome peut
// abandonner une phrase en cours de route.
let phrasesEnCours = [];

function syntheseVocaleDisponible() {
  return typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";
}

function debloquerSyntheseVocale() {
  debloquerAudio();
  if (syntheseVocaleDebloquee || !syntheseVocaleDisponible()) return;
  try {
    const u = new SpeechSynthesisUtterance(".");
    u.volume = 0;
    u.rate = 2;
    u.lang = "fr-FR";
    u.onstart = () => { syntheseVocaleDebloquee = true; };
    u.onend = () => { syntheseVocaleDebloquee = true; };
    window.speechSynthesis.resume();
    window.speechSynthesis.speak(u);
  } catch (e) {
    // Sans conséquence : la réponse s'affichera simplement à l'écran.
  }
}

// Numéro de la lecture en cours : une lecture interrompue ne doit pas
// déclencher la suite prévue (reprise de l'écoute, par exemple).
let numeroLecture = 0;

// Rend le haut-parleur au système. Sur iPhone, tant que le lecteur garde le
// dernier son chargé, la session audio reste « lecture » : la dictée qui
// démarre juste après n'entend alors que du silence.
function libererAudio() {
  // Pendant le tout premier appui, le son muet qui débloque la voix est en
  // cours : on ne l'interrompt pas (sinon la voix resterait bloquée).
  try {
    if (lecteurAudio && lecteurAudioDebloque) {
      lecteurAudio.onended = null; lecteurAudio.onerror = null; lecteurAudio.onloadedmetadata = null;
      lecteurAudio.pause();
      lecteurAudio.removeAttribute("src");
      lecteurAudio.load();
    }
  } catch (_e) { /* ignoré */ }
  try { if (syntheseVocaleDebloquee && syntheseVocaleDisponible()) window.speechSynthesis.cancel(); } catch (_e) { /* ignoré */ }
}

function arreterLecture() {
  numeroLecture += 1;
  try { if (lecteurAudio) { lecteurAudio.onended = null; lecteurAudio.onerror = null; lecteurAudio.pause(); } } catch (_e) { /* ignoré */ }
  if (!syntheseVocaleDisponible()) return;
  phrasesEnCours = [];
  try { window.speechSynthesis.cancel(); } catch (e) { /* ignoré */ }
}

// Découpe en phrases courtes : Chrome coupe les lectures trop longues au bout
// d'une quinzaine de secondes.
function decouperPourLecture(texte) {
  const morceaux = [];
  textepourVoix(texte).split(/(?<=[.!?;])\s+/).forEach((phrase) => {
    let reste = phrase.trim();
    while (reste.length > 180) {
      const coupe = reste.lastIndexOf(",", 180) > 60 ? reste.lastIndexOf(",", 180) + 1 : reste.lastIndexOf(" ", 180);
      morceaux.push(reste.slice(0, coupe > 0 ? coupe : 180).trim());
      reste = reste.slice(coupe > 0 ? coupe : 180).trim();
    }
    if (reste) morceaux.push(reste);
  });
  return morceaux;
}

// onFin est appelé une seule fois, quand la lecture est terminée (jamais si
// elle a été interrompue). Certains navigateurs oublient de signaler la fin
// d'une lecture : une minuterie de secours, calée sur la longueur du texte,
// prend alors le relais.
// Coupe le texte après sa première phrase (si elle n'est pas trop courte et
// qu'il reste assez de texte derrière pour que ça vaille le coup).
function premierePhrase(texte) {
  const m = texte.match(/^(.{25,220}?[.!?])\s+(.{40,})$/s);
  return m ? [m[1], m[2]] : [texte, ""];
}

function lireAVoixHaute(texte, onFin) {
  const voixG = voixGoogleChoisie();
  const propre = textepourVoix(texte || "").trim();
  if (voixG && !voixGoogleIndisponible && propre && propre.length <= 3000) {
    arreterLecture();
    const numero = numeroLecture;
    let termine = false;
    const terminer = () => { if (termine || numero !== numeroLecture) return; termine = true; if (onFin) onFin(); };
    // En cas d'échec (réseau, clé), la voix de l'iPhone prend le relais.
    const secours = () => { if (numero === numeroLecture) lireAVoixHauteIphone(texte, onFin); };
    // La première phrase est fabriquée à part : elle se fait plus vite et
    // commence à être lue pendant que le reste se prépare.
    const [debut, suite] = premierePhrase(propre);
    const sonSuite = suite ? syntheseGoogle(suite, voixG) : null;
    sonSuite?.catch(() => {});
    syntheseGoogle(debut, voixG)
      .then((b64) => {
        if (numero !== numeroLecture) return;
        jouerAudio(b64, {
          onRefus: secours,
          onFin: () => {
            if (numero !== numeroLecture) return;
            if (!sonSuite) { terminer(); return; }
            sonSuite
              .then((b) => { if (numero === numeroLecture) jouerAudio(b, { onFin: terminer, onRefus: terminer }); })
              .catch(() => { if (numero === numeroLecture) lireAVoixHauteIphone(suite, onFin); });
          },
        });
      })
      .catch(secours);
    return;
  }
  lireAVoixHauteIphone(texte, onFin);
}

function lireAVoixHauteIphone(texte, onFin) {
  const morceaux = syntheseVocaleDisponible() && texte ? decouperPourLecture(texte) : [];
  if (morceaux.length === 0) { if (onFin) setTimeout(onFin, 0); return; }
  const synth = window.speechSynthesis;
  const pretPourAnnuler = synth.speaking || synth.pending;
  if (pretPourAnnuler) arreterLecture();
  numeroLecture += 1;
  const numero = numeroLecture;
  let termine = false;
  const terminer = () => {
    if (termine || numero !== numeroLecture) return;
    termine = true;
    if (onFin) onFin();
  };
  const lancer = () => {
    if (numero !== numeroLecture) return;
    try {
      synth.resume();
      const voix = choisirVoixFrancaise();
      phrasesEnCours = morceaux.map((m) => {
        const u = new SpeechSynthesisUtterance(m);
        u.lang = "fr-FR";
        if (voix) u.voice = voix;
        u.rate = 1.05;
        u.volume = 1;
        return u;
      });
      const derniere = phrasesEnCours[phrasesEnCours.length - 1];
      derniere.onend = terminer;
      derniere.onerror = terminer;
      phrasesEnCours.forEach((u) => synth.speak(u));
      const dureeEstimee = morceaux.join(" ").length * 85 + 2500;
      setTimeout(terminer, dureeEstimee);
    } catch (e) {
      terminer();
    }
  };
  // Une lecture lancée juste après une annulation est parfois ignorée par
  // Chrome et Safari : on laisse un court délai.
  if (pretPourAnnuler) setTimeout(lancer, 150);
  else lancer();
}

// Onglet d'ouverture demandé dans l'adresse, par exemple par un raccourci
// Siri : techni-pac.vercel.app/?onglet=assistant
const ONGLETS_VALIDES = ["dashboard", "assistant", "rapports", "clients", "planning", "rappels", "devis", "fluides", "daikin", "fournisseurs", "facturation", "parametres"];
function ongletDepuisAdresse() {
  try {
    const demande = new URLSearchParams(window.location.search).get("onglet");
    if (demande && ONGLETS_VALIDES.includes(demande)) {
      // On retire le paramètre de l'adresse : un rechargement de la page ne
      // doit pas ramener sur l'assistant.
      window.history.replaceState(null, "", window.location.pathname + window.location.hash);
      return demande;
    }
  } catch (e) {
    // Adresse illisible : on ouvre le tableau de bord.
  }
  return "dashboard";
}

/* Bouton micro flottant, présent sur tous les onglets sauf l'assistant : un
   appui, on parle, et la question part vers l'assistant. L'écoute démarre
   dans le geste lui-même, condition imposée par Safari pour accéder au micro.
   Sans reconnaissance vocale sur l'appareil, le bouton ouvre simplement
   l'onglet Assistant. */
/* ---------- Écoute « patiente » ----------
   Par défaut, la reconnaissance vocale s'arrête au premier blanc. Ici, on
   continue d'écouter tant que la personne n'est pas restée silencieuse
   SILENCE_FIN_MS d'affilée : on peut chercher ses mots sans que la demande
   parte à moitié. Un appui sur le bouton envoie tout de suite.
   Si le navigateur coupe l'écoute de lui-même pendant une pause (Safari le
   fait), on la relance et on ajoute la suite au texte déjà dicté. */
// 2 secondes de silence suffisent pour finir une phrase (5 s auparavant :
// la demande partait 3 secondes trop tard). Un appui sur le micro envoie
// tout de suite.
const SILENCE_FIN_MS = 2000;
// Durée maximale d'une demande dictée : au-delà, on envoie ce qui a été dit.
const DICTEE_MAX_MS = 60000;

// Assemble les morceaux dictés. Selon le navigateur, chaque résultat contient
// soit un nouveau morceau, soit toute la phrase depuis le début (Safari en
// écoute continue) : on évite ainsi les répétitions.
function assemblerDictee(resultats) {
  let texte = "";
  for (let i = 0; i < resultats.length; i++) {
    const morceau = resultats[i][0].transcript.trim();
    if (!morceau) continue;
    const debut = texte.toLowerCase();
    if (debut && morceau.toLowerCase().startsWith(debut)) texte = morceau;
    else texte = texte ? `${texte} ${morceau}` : morceau;
  }
  return texte;
}

// Micro « sourd » : ouvert (pastille orange) mais ne recevant rien. Arrive
// surtout en voiture : juste après la voix de l'assistant, l'iPhone fait
// basculer le Bluetooth du mode musique au mode kit mains libres, et une
// écoute ouverte pendant ce basculement peut rester sourde. Si aucune parole
// n'est détectée au bout de DELAI_SURDITE_MS, l'écoute est refermée puis
// rouverte (le basculement est fini entre-temps), jusqu'à RELANCES_SURDITE fois.
const DELAI_SURDITE_MS = 6000;
const RELANCES_SURDITE = 2;

function ecoutePatiente(Reconnaissance, { onDebut, onPartiel, onErreur, onFin, patience = 8000 }) {
  const debutEcoute = Date.now();
  let relances = 0;
  let dejaDicte = "";      // texte des écoutes précédentes (après relance)
  let enCours = "";        // texte de l'écoute en cours
  let minuterie = null;
  let rec = null;
  let fini = false;
  let annule = false;
  let entendu = false;
  let paroleDetectee = false;
  let relancesSurdite = 0;
  let relanceVolontaire = false;
  let minuterieSurdite = null;
  let minuterieMax = null;

  const texteComplet = () => [dejaDicte, enCours].filter(Boolean).join(" ").trim();

  const terminer = (erreur) => {
    if (fini) return;
    fini = true;
    clearTimeout(minuterie);
    clearTimeout(minuterieSurdite);
    clearTimeout(minuterieMax);
    try { rec?.stop(); } catch (_e) { /* déjà arrêtée */ }
    onFin(annule ? "" : texteComplet(), erreur);
  };

  // Rien détecté depuis l'ouverture : on referme et on rouvre le micro.
  const armerSurdite = () => {
    clearTimeout(minuterieSurdite);
    minuterieSurdite = setTimeout(() => {
      // Aucun mot reconnu. Le bruit (route, moteur) ne prouve pas que la dictée
      // marche : en voiture, le micro reçoit du son mais rien n'était jamais
      // reconnu, et l'appli attendait sans rien dire. On rouvre donc aussi
      // dans ce cas.
      if (fini || entendu) return;
      if (relancesSurdite >= RELANCES_SURDITE) {
        // Vraiment rien reçu : inutile d'attendre. Du son mais aucun mot :
        // on laisse le temps de répondre, la fin le signalera.
        if (!paroleDetectee) terminer("sourd");
        return;
      }
      relancesSurdite++;
      relanceVolontaire = true;
      const ancienne = rec;
      try { rec?.abort(); } catch (_e) { /* déjà fermée */ }
      // Si le micro bloqué ne signale même pas sa fermeture, on rouvre quand même.
      setTimeout(() => { if (relanceVolontaire && rec === ancienne && !fini) ancienne.onend?.(); }, 1500);
    }, DELAI_SURDITE_MS);
  };

  const armerSilence = () => {
    clearTimeout(minuterie);
    minuterie = setTimeout(() => terminer(), SILENCE_FIN_MS);
  };

  const demarrer = () => {
    rec = new Reconnaissance();
    rec.lang = "fr-FR";
    rec.interimResults = true;
    rec.continuous = true;
    enCours = "";
    // Parole, ou au moins du son (bruit de la route…) : le micro reçoit bien.
    rec.onspeechstart = () => { paroleDetectee = true; };
    rec.onsoundstart = () => { paroleDetectee = true; };
    rec.onresult = (ev) => {
      const avant = texteComplet();
      enCours = assemblerDictee(ev.results);
      const texte = texteComplet();
      // Safari renvoie parfois le même texte en boucle (bruit de fond) : seul
      // un texte qui change compte comme de la parole. Sinon la minuterie de
      // silence était relancée sans fin, le micro restait rouge et la phrase
      // dictée restait dans la zone de saisie sans partir.
      if (texte === avant && entendu) return;
      if (!texte) return;
      if (!entendu) {
        entendu = true;
        clearTimeout(minuterieMax);
        minuterieMax = setTimeout(() => terminer(), DICTEE_MAX_MS);
      }
      onPartiel(texte);
      armerSilence();
    };
    rec.onerror = (ev) => {
      if (ev.error === "no-speech" || ev.error === "aborted") return;
      onErreur?.(ev.error);
      // Micro indisponible ou refusé, pas de réseau : relancer ne servirait à
      // rien, on s'arrête en le disant.
      if (["not-allowed", "service-not-allowed", "audio-capture", "network", "language-not-supported"].includes(ev.error)) terminer(ev.error);
    };
    rec.onend = () => {
      if (fini) return;
      if (relanceVolontaire) {
        // Réouverture après un micro resté sourd, le temps que le son se libère.
        relanceVolontaire = false;
        libererAudio();
        setTimeout(() => {
          if (fini) return;
          try { demarrer(); armerSurdite(); } catch (_e) { terminer("sourd"); }
        }, 400);
        return;
      }
      // Coupure par le navigateur pendant une pause : on reprend l'écoute,
      // la minuterie de silence décidera de la fin.
      if (entendu) {
        dejaDicte = texteComplet();
        enCours = "";
        armerSilence();
        try { demarrer(); return; } catch (_e) { /* relance refusée */ }
      }
      // L'iPhone coupe parfois l'écoute au bout de quelques secondes sans
      // parole : on la relance tant que le délai de patience n'est pas écoulé
      // (le temps de réfléchir à sa réponse).
      if (Date.now() - debutEcoute < patience && relances < 15) {
        relances++;
        try { demarrer(); return; } catch (_e) { /* relance refusée */ }
      }
      terminer(!entendu && relancesSurdite > 0 ? "sourd" : undefined);
    };
    rec.start();
  };

  demarrer(); // peut lever une erreur : à l'appelant de la gérer
  onDebut?.();
  armerSurdite();
  // Filet : si l'iPhone n'entend rien du tout (micro pas vraiment ouvert après
  // la voix de l'assistant), on ne reste pas bloqué sur « Je t'écoute… ».
  minuterie = setTimeout(() => { if (!entendu) terminer(relancesSurdite > 0 ? "sourd" : undefined); }, patience);
  return {
    envoyer: () => terminer(),
    annuler: () => { annule = true; terminer(); try { rec?.abort(); } catch (_e) { /* rien */ } },
  };
}

function BoutonMicroFlottant({ onTexte, onOuvrir }) {
  const [ecoute, setEcoute] = useState(false);
  const [transcription, setTranscription] = useState("");
  const [info, setInfo] = useState("");
  const recRef = useRef(null);
  const texteRef = useRef("");

  useEffect(() => () => recRef.current?.annuler?.(), []);

  const Reconnaissance = typeof window !== "undefined" ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null;

  const appuyer = () => {
    // D'abord couper une éventuelle lecture, puis réveiller la voix pendant le
    // geste (l'inverse annulerait aussitôt le réveil).
    arreterLecture();
    debloquerSyntheseVocale();
    if (!Reconnaissance) { onOuvrir(); return; }
    // Pendant l'écoute, un appui envoie tout de suite ce qui a été dit.
    if (ecoute) { recRef.current?.envoyer(); return; }

    setInfo("");
    setTranscription("");
    texteRef.current = "";
    try {
      reveillerAssistant();
      libererAudio();
      recRef.current = ecoutePatiente(Reconnaissance, {
        onDebut: () => setEcoute(true),
        onPartiel: (texte) => { texteRef.current = texte; setTranscription(texte); },
        onErreur: (erreur) => {
          if (erreur === "not-allowed" || erreur === "service-not-allowed") setInfo("Micro bloqué : autorise-le dans les réglages du navigateur.");
        },
        onFin: (texte, erreur) => {
          setEcoute(false);
          setTranscription("");
          texteRef.current = "";
          if (texte) onTexte(texte);
          else if (erreur === "sourd") setInfo("Je ne t'entends pas : réappuie sur le micro. En voiture, le Bluetooth met parfois un moment à donner le micro.");
          else if (!erreur) setInfo("Je n'ai rien entendu.");
        },
      });
    } catch (e) {
      setEcoute(false);
      onOuvrir();
    }
  };

  // Le message d'erreur disparaît de lui-même après quelques secondes.
  useEffect(() => {
    if (!info) return;
    const t = setTimeout(() => setInfo(""), 4000);
    return () => clearTimeout(t);
  }, [info]);

  return createPortal(
    <div className="micro-flottant">
      {(ecoute || info) && (
        <div className="micro-flottant-bulle">
          {info || transcription || "Je t'écoute…"}
          {!info && transcription && <div className="micro-flottant-astuce">Appuie sur le micro pour envoyer</div>}
        </div>
      )}
      <button
        className={"micro-flottant-btn" + (ecoute ? " en-ecoute" : "")}
        onClick={appuyer}
        aria-label={ecoute ? "Arrêter l'écoute" : "Parler à l'assistant"}
        title={ecoute ? "Arrêter l'écoute" : "Parler à l'assistant"}
      >
        <Icon name="mic" size={26} />
      </button>
    </div>,
    document.body,
  );
}

const SUGGESTIONS_ASSISTANT = [
  "Fais-moi mon briefing du jour",
  "Qu'est-ce que j'ai demain ?",
  "Quels devis je dois relancer ?",
  "Qu'est-ce qui reste à facturer ?",
];

const ASSISTANT_MODE_KEY = "techni-pac-assistant-mode";

function modeTexteEnregistre() {
  try {
    return localStorage.getItem(ASSISTANT_MODE_KEY) === "texte";
  } catch (e) {
    return false;
  }
}

/* L'assistant a deux présentations :
   - le mode vocal (par défaut) : un grand bouton, on parle, il répond à voix
     haute puis se remet à écouter quelques secondes (mode conversation) ;
   - le mode texte : le fil de la conversation, avec saisie au clavier.
   Les propositions à valider s'affichent dans les deux modes. */
/* ---------- Débrief du matin ----------
   Préparé chaque matin par l'assistant (heure réglée dans Paramètres →
   Notifications, 6h30 par défaut) : factures fournisseurs reçues par mail
   (rangement proposé, ou fait en mode automatique) et mails à traiter. Les
   propositions se valident ici, ou à la voix avec Siri (« fais-moi le point »). */
// Barre de progression (validation de plusieurs propositions).
function BarreProgression({ faites, total, libelle, collante = false }) {
  const pct = total ? Math.round((faites / total) * 100) : 0;
  return (
    <div className={"barre-progression" + (collante ? " collante" : "")} role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={faites}>
      <div className="barre-progression-texte"><span>{libelle || "Validation en cours…"}</span><strong>{faites}/{total}</strong></div>
      <div className="barre-progression-piste"><span style={{ width: Math.max(4, pct) + "%" }} /></div>
    </div>
  );
}

const ADRESSE_MAIL_VALIDE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const LIBELLES_STATUT_DEBRIEF = { a_valider: "À valider", fait: "Fait", ignore: "Ignoré", erreur: "Erreur" };

// Erreur réseau passagère (délai dépassé, connexion coupée).
const erreurReseau = (m) => /AbortError|aborted|Failed to fetch|NetworkError|Load failed|FetchError|Failed to send a request/i.test(String(m || ""));

async function lireDernierDebrief() {
  let res = null;
  // Un second essai si le serveur a tardé ou si la connexion a sauté
  // (retour de veille, serveur occupé par une validation en cours).
  for (let essai = 0; essai < 2; essai++) {
    res = await supabase.from("debriefs").select("data").order("id", { ascending: false }).limit(1);
    if (!res.error || !erreurReseau(res.error.message)) break;
  }
  const { data, error } = res;
  if (error) {
    if (/debriefs/.test(error.message)) throw new Error("La table du débrief n'existe pas encore : lance le script SQL du débrief dans Supabase.");
    if (erreurReseau(error.message)) throw new Error("Le serveur met trop de temps à répondre. Réessaie dans un instant avec « Refaire »… ou recharge la page.");
    throw new Error(error.message);
  }
  return data && data[0] ? data[0].data : null;
}

function CarteDebrief() {
  const [debrief, setDebrief] = useState(undefined); // undefined = chargement, null = aucun
  // Toujours fermée à l'ouverture : on la déplie si besoin.
  const [ouvert, setOuvert] = useState(false);
  const [enCours, setEnCours] = useState(false);
  const [progression, setProgression] = useState(null); // { faites, total } pendant « Tout valider »
  const [preparation, setPreparation] = useState(false);
  const [message, setMessage] = useState(null);

  const charger = async () => {
    try {
      const d = await lireDernierDebrief();
      setDebrief(d);
      return d;
    } catch (e) {
      // On garde le débrief déjà affiché : une lecture ratée ne doit pas le
      // faire disparaître (« Pas encore de débrief »).
      setDebrief((avant) => (avant === undefined ? null : avant));
      setMessage({ type: "erreur", texte: String(e.message || e) });
      return null;
    }
  };
  useEffect(() => {
    charger();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const preparer = async () => {
    setPreparation(true);
    setMessage(null);
    const avant = debrief?.genere_le;
    try {
      await appelerAssistantCorps({ debrief: true });
      // Préparation en arrière-plan (1 à 3 minutes) : on regarde régulièrement.
      for (let i = 0; i < 30; i++) {
        await new Promise((ok) => setTimeout(ok, 8000));
        const d = await lireDernierDebrief().catch(() => null);
        if (d && d.genere_le !== avant) { setDebrief(d); setOuvert(true); break; }
      }
    } catch (e) {
      setMessage({ type: "erreur", texte: String(e.message || e) });
    }
    setPreparation(false);
  };

  // Validation par petits paquets : chaque rangement (OneDrive) ou envoi
  // (Pennylane) prend plusieurs secondes côté serveur. Tout valider d'un coup
  // (28 propositions) dépassait le temps maximum d'une fonction Supabase : la
  // demande était coupée et le bouton restait sur « En cours… ».
  const TAILLE_PAQUET = 2;
  const traiter = async (ids, ignorer = false) => {
    setEnCours(true);
    setMessage(null);
    const paquets = [];
    for (let i = 0; i < ids.length; i += ignorer ? ids.length : TAILLE_PAQUET) paquets.push(ids.slice(i, i + (ignorer ? ids.length : TAILLE_PAQUET)));
    let faites = 0;
    const erreurs = [];
    let echecsDeSuite = 0;
    if (ids.length > 1) setProgression({ faites: 0, total: ids.length });
    for (let n = 0; n < paquets.length; n++) {
      try {
        const r = await appelerAssistantCorps({ debrief_valider: { date: debrief.date, ids: paquets[n], ignorer } });
        faites += r.faites || 0;
        if (r.erreurs?.length) erreurs.push(...r.erreurs);
        echecsDeSuite = 0;
      } catch (e) {
        const texte = String(e.message || e);
        erreurs.push(erreurReseau(texte) ? "connexion coupée pendant l'envoi (ce paquet est peut-être quand même passé : vérifie les statuts)" : texte);
        echecsDeSuite++;
      }
      if (ids.length > 1) {
        setProgression({ faites: Math.min(ids.length, (n + 1) * TAILLE_PAQUET), total: ids.length });
        await charger(); // les statuts « Fait » apparaissent au fur et à mesure
      }
      if (echecsDeSuite >= 2) { erreurs.push("arrêté après deux échecs de suite : réessaie « Tout valider » pour la suite"); break; }
    }
    if (!ignorer) setMessage({ type: erreurs.length ? "erreur" : "ok", texte: erreurs.length ? `Fait : ${faites}. Problème : ${erreurs.join(" | ")}` : `C'est fait (${faites}).` });
    await charger();
    setProgression(null);
    setEnCours(false);
  };

  if (debrief === undefined) return null;
  const actions = debrief?.actions || [];
  const enAttente = actions.filter((a) => a.statut === "a_valider");
  const estDuJour = debrief && debrief.date === toLocalISODate(new Date());

  return (
    <section className="card carte-debrief">
      <div className="carte-debrief-tete">
        <button type="button" className="carte-debrief-titre" onClick={() => setOuvert(!ouvert)} aria-expanded={ouvert}>
          <Icon name={ouvert ? "chevronDown" : "chevronRight"} size={16} />
          <span>
            <strong>{debrief ? (estDuJour ? "Débrief du jour" : `Dernier débrief : ${new Date(debrief.date + "T12:00:00").toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" })}`) : "Débrief du matin"}</strong>
            {enAttente.length > 0 && <span className="pill pill-warm">{enAttente.length} à valider</span>}
            {debrief && <span className={"pill " + (debrief.mode === "automatique" ? "pill-ok" : "pill-muted")}>{debrief.mode === "automatique" ? "Automatique" : "Semaine de test"}</span>}
          </span>
        </button>
        <span className="carte-debrief-boutons">
          {debrief?.texte && (
            <button type="button" className="btn-ghost small" onClick={() => { syntheseVocaleDebloquee = true; debloquerAudio(); lireAVoixHaute(debrief.texte); }}>
              <Icon name="volume" size={14} /> Écouter
            </button>
          )}
          <button type="button" className="btn-ghost small" onClick={preparer} disabled={preparation}>
            {preparation ? "Préparation… (1 à 3 min)" : debrief ? "Refaire" : "Préparer maintenant"}
          </button>
        </span>
      </div>

      {message && (
        <div className={"entretien-annuel-badge " + (message.type === "ok" ? "ok" : "late")}>
          <Icon name={message.type === "ok" ? "check" : "alert"} size={14} /> {message.texte}
        </div>
      )}

      {ouvert && (
        <>
          {debrief ? (
            <>
              <p className="carte-debrief-texte">{debrief.texte}</p>
              {progression && <BarreProgression collante faites={progression.faites} total={progression.total} />}
              {actions.length > 0 && (
                <ul className="carte-debrief-actions">
                  {actions.map((a) => (
                    <li key={a.id} className={"debrief-action statut-" + a.statut}>
                      <div className="debrief-action-texte">
                        {a.resume}
                        {a.erreur && <div className="hint alerte">{a.erreur}</div>}
                      </div>
                      {a.statut === "a_valider" ? (
                        <span className="debrief-action-boutons">
                          <button type="button" className="btn-ghost small" onClick={() => traiter([a.id], true)} disabled={enCours}>Ignorer</button>
                          <button type="button" className="btn-small btn-valide" onClick={() => traiter([a.id])} disabled={enCours}><Icon name="check" size={13} /> Valider</button>
                        </span>
                      ) : (
                        <span className={"pill " + (a.statut === "fait" ? "pill-ok" : a.statut === "erreur" ? "pill-warm" : "pill-muted")}>{LIBELLES_STATUT_DEBRIEF[a.statut] || a.statut}</span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {enAttente.length > 1 && !progression && (
                <button type="button" className="btn-primary assistant-tout-valider" onClick={() => traiter(enAttente.map((a) => a.id))} disabled={enCours}>
                  {enCours ? (progression ? `En cours… ${progression.faites}/${progression.total}` : "En cours…") : `Tout valider (${enAttente.length})`}
                </button>
              )}
              <p className="hint">Préparé le {new Date(debrief.genere_le).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })} · {debrief.nb_mails || 0} mail(s) analysé(s). En voiture, dis à Siri : « fais-moi le point ».</p>
              {debrief.diagnostic && /pas réussi|pas pu/.test(debrief.texte || "") && <p className="hint">Détail technique : {debrief.diagnostic}</p>}
            </>
          ) : (
            <p className="hint">Pas encore de débrief. Il est préparé chaque matin à l'heure réglée dans Paramètres → Notifications (6h30 par défaut), ou tout de suite avec « Préparer maintenant ».</p>
          )}
        </>
      )}
    </section>
  );
}

function Assistant({ messages, setMessages, actions, setActions, onAppliquerAction, onMemoire, texteAEnvoyer, onTexteEnvoye, fournisseurs = [], prenom = "", settings = null }) {
  const [aSigner, setASigner] = useState(null);
  // Texte en cours de frappe : gardé aussi si l'application est fermée.
  const [saisie, setSaisie] = useState(() => lireStockage(CLE_SAISIE_ASSISTANT, "") || "");
  useEffect(() => { ecrireStockage(CLE_SAISIE_ASSISTANT, saisie ? saisie : null); }, [saisie]);
  // Zone de saisie : s'agrandit avec le texte (retour à la ligne visible).
  const saisieRef = useRef(null);
  useLayoutEffect(() => {
    const z = saisieRef.current;
    if (!z) return;
    z.style.height = "auto";
    z.style.height = Math.min(z.scrollHeight, 140) + "px";
    z.style.overflowY = z.scrollHeight > 140 ? "auto" : "hidden";
  }, [saisie]);
  const [chargement, setChargement] = useState(false);
  const [ecoute, setEcoute] = useState(false);
  const [parle, setParle] = useState(false);
  const [voixActive, setVoixActive] = useState(voixActiveEnregistree);
  const [modeTexte, setModeTexte] = useState(modeTexteEnregistre);
  const [infoMicro, setInfoMicro] = useState("");
  const [transcription, setTranscription] = useState("");
  const [derniereQuestion, setDerniereQuestion] = useState("");
  const [conversation, setConversation] = useState(false);
  const [attenteAppui, setAttenteAppui] = useState(false);
  const reconnaissanceRef = useRef(null);
  const transcriptionRef = useRef("");
  const finRef = useRef(null);
  const envoyerRef = useRef(null);
  const ecouterRef = useRef(null);
  const ecouteRef = useRef(false);
  // Lus au moment de la reprise automatique de l'écoute.
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const conversationRef = useRef(false);
  const modeTexteRef = useRef(modeTexte);
  modeTexteRef.current = modeTexte;

  const Reconnaissance = typeof window !== "undefined" ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null;
  const syntheseDispo = syntheseVocaleDisponible();

  const changerConversation = (active) => {
    conversationRef.current = active;
    setConversation(active);
  };

  useEffect(() => {
    if (modeTexte) finRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, actions, chargement, modeTexte]);

  // La liste des voix se charge en différé sur certains navigateurs.
  useEffect(() => {
    if (!syntheseDispo) return;
    window.speechSynthesis.getVoices();
    const recharger = () => window.speechSynthesis.getVoices();
    window.speechSynthesis.addEventListener?.("voiceschanged", recharger);
    return () => {
      window.speechSynthesis.removeEventListener?.("voiceschanged", recharger);
      arreterLecture();
      conversationRef.current = false;
      reconnaissanceRef.current?.annuler?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Lit une réponse. En mode vocal, si la conversation est en cours, l'écoute
  // reprend toute seule à la fin de la lecture.
  const parler = (texte, { relancer = true } = {}) => {
    const reprendre = () => {
      setParle(false);
      if (relancer && conversationRef.current) {
        // Petit temps pour que l'iPhone libère le haut-parleur avant le micro
        // (et, en voiture, que le Bluetooth passe en mode kit mains libres).
        setTimeout(() => ecouterRef.current?.({ auto: true }), 1000);
      }
    };
    if (!voixActive || !syntheseDispo) {
      // Sans voix, l'écoute ne reprend pas toute seule : rien ne
      // signalerait à l'utilisateur qu'il peut répondre.
      changerConversation(false);
      return;
    }
    setParle(true);
    // Le micro vient parfois de se libérer : sur iPhone, parler tout de suite
    // après l'écoute peut rester muet. Si l'utilisateur a repris la parole
    // entre-temps (arreterLecture), la réponse n'est pas lue par-dessus.
    const numero = numeroLecture;
    setTimeout(() => { if (numero === numeroLecture) lireAVoixHaute(texte, reprendre); else setParle(false); }, 250);
  };

  const basculerVoix = () => {
    const nouvelle = !voixActive;
    setVoixActive(nouvelle);
    try { localStorage.setItem(ASSISTANT_VOIX_KEY, nouvelle ? "true" : "false"); } catch (e) { /* ignoré */ }
    if (!nouvelle) { arreterLecture(); setParle(false); changerConversation(false); }
    else { debloquerSyntheseVocale(); lireAVoixHaute("Voix activée."); }
  };

  const basculerMode = () => {
    const texte = !modeTexte;
    setModeTexte(texte);
    try { localStorage.setItem(ASSISTANT_MODE_KEY, texte ? "texte" : "vocal"); } catch (e) { /* ignoré */ }
    changerConversation(false);
    setAttenteAppui(false);
    if (texte) setSaisie("");
  };

  const ajouterMessage = (role, content, extra = {}) => {
    setMessages((liste) => [...liste, { id: "m" + Date.now() + Math.random().toString(16).slice(2, 6), role, content, le: Date.now(), ...extra }]);
  };

  // Une action peut être immédiate (planning, devis) ou passer par le
  // serveur (e-mail) : on attend le résultat dans les deux cas.
  const executerAction = async (action) => {
    // Mail fournisseur dont le destinataire n'a pas encore été choisi.
    if (action.type === "email" && !ADRESSE_MAIL_VALIDE.test(String(action.item?.a || "").trim())) {
      ajouterMessage("assistant", "Choisis d'abord le fournisseur (ou l'adresse) dans la liste de la carte du mail, puis renvoie.", { erreur: true });
      return false;
    }
    try {
      // Suppression de plusieurs e-mails ou fichiers : faite par petits
      // paquets, avec une barre qui avance au fil des suppressions.
      const cleListe = action.type === "suppression_email" ? "ids" : action.type === "suppression_onedrive" ? "item_ids" : null;
      const liste = cleListe && Array.isArray(action.item?.[cleListe]) ? action.item[cleListe] : null;
      if (liste && liste.length > 1) {
        const quoi = action.type === "suppression_email" ? "e-mail" : "fichier";
        const taille = Math.max(1, Math.ceil(liste.length / 20));
        let faits = 0; let echecs = 0; let derniereErreur = null;
        setProgressionDetail({ faites: 0, total: liste.length, libelle: `Suppression des ${quoi}s…` });
        for (let i = 0; i < liste.length; i += taille) {
          const paquet = liste.slice(i, i + taille);
          try {
            await onAppliquerAction({ ...action, item: { ...action.item, [cleListe]: paquet } });
            faits += paquet.length;
          } catch (e) {
            echecs += paquet.length;
            derniereErreur = e;
          }
          setProgressionDetail({ faites: faits + echecs, total: liste.length, libelle: `Suppression des ${quoi}s…` });
        }
        setProgressionDetail(null);
        if (!faits) throw derniereErreur || new Error("rien n'a pu être supprimé");
        if (echecs) ajouterMessage("assistant", `${faits} ${quoi}${faits > 1 ? "s" : ""} supprimé${faits > 1 ? "s" : ""}, ${echecs} n'${echecs > 1 ? "ont" : "a"} pas pu l'être${derniereErreur ? ` (${derniereErreur.message || derniereErreur})` : ""}.`, { erreur: true });
        return true;
      }
      const r = await onAppliquerAction(action);
      return r === "deja" ? "deja" : !!r;
    } catch (e) {
      setProgressionDetail(null);
      const quoi = action.type === "email" ? "L'e-mail n'a pas pu partir" : action.type === "classer_pj" ? "Le fichier n'a pas pu être rangé" : action.type === "dossier" ? "Le dossier n'a pas pu être créé" : action.type === "pennylane_fournisseur" ? "La facture n'a pas pu être envoyée dans Pennylane" : action.type === "suppression_onedrive" ? "Les fichiers n'ont pas pu être supprimés" : action.type === "suppression_email" ? "Les e-mails n'ont pas pu être supprimés" : action.type === "suppression" ? "Suppression impossible" : "Enregistrement impossible";
      ajouterMessage("assistant", `${quoi} : ${e?.message || e}`, { erreur: true });
      return false;
    }
  };

  const [actionsEnCours, setActionsEnCours] = useState(false);
  const [progressionActions, setProgressionActions] = useState(null); // { faites, total, enCours: id }
  const [progressionDetail, setProgressionDetail] = useState(null); // suppressions en cours : { faites, total, libelle }

  const validerAction = async (action) => {
    // Document à signer : on ouvre la fenêtre de signature (rien n'est envoyé avant).
    if (action.type === "signature_document") { setASigner(action); return; }
    setActionsEnCours(true);
    const ok = await executerAction(action);
    setActionsEnCours(false);
    setActions((liste) => liste.filter((a) => a.id !== action.id));
    // Note pour l'assistant (invisible) : c'est l'utilisateur qui a validé au
    // bouton, l'assistant ne doit pas croire qu'il l'a fait de lui-même.
    const note = { pourAssistant: "(Validé par l'utilisateur avec le bouton.)" };
    if (ok && action.type === "email") ajouterMessage("assistant", "E-mail envoyé.", note);
    if (ok && action.type === "suppression") ajouterMessage("assistant", "Supprimé.", note);
    if (ok && action.type === "classer_pj") ajouterMessage("assistant", "Fichier rangé dans OneDrive.", note);
    if (ok && action.type === "regle") ajouterMessage("assistant", "Règle de classement ajoutée.", note);
    if (ok && action.type === "pennylane_fournisseur") ajouterMessage("assistant", ok === "deja" ? "Cette facture était déjà dans Pennylane : rien à refaire." : "Facture envoyée dans Pennylane.", note);
    if (ok && action.type === "debrief_valider") ajouterMessage("assistant", "Propositions du débrief validées.", note);
    if (ok && action.type === "habitude") ajouterMessage("assistant", "C'est retenu, je ferai comme ça la prochaine fois.", note);
    if (ok && action.type === "suppression_email") ajouterMessage("assistant", "E-mails supprimés (ils sont dans la corbeille de Gmail pendant 30 jours si besoin).", note);
    if (ok && action.type === "suppression_onedrive") ajouterMessage("assistant", "Fichiers supprimés de OneDrive (ils sont dans la corbeille du OneDrive si besoin).", note);
    if (ok && action.type === "dossier") ajouterMessage("assistant", (action.item?.chemins?.length || 0) > 1 ? "Dossiers créés dans OneDrive." : "Dossier créé dans OneDrive.", note);
    if (ok && !["email", "suppression", "suppression_onedrive", "suppression_email", "classer_pj", "regle", "pennylane_fournisseur", "debrief_valider", "dossier", "habitude"].includes(action.type)) ajouterMessage("assistant", "C'est enregistré.", note);
    return ok;
  };

  const annulerAction = (action) => {
    setActions((liste) => liste.filter((a) => a.id !== action.id));
  };

  const validerTout = async ({ silencieux = false } = {}) => {
    // Filet de sécurité : jamais deux fois le même e-mail (même destinataire),
    // seul le plus récent part.
    const aFaire = actions.filter((a, i) => a.type !== "signature_document" && !actions.slice(i + 1).some((b) => memeCreneau(a, b)));
    if (!aFaire.length) { const sig = actions.find((a) => a.type === "signature_document"); if (sig) setASigner(sig); return; }
    setActionsEnCours(true);
    let nb = 0;
    let deja = 0; // factures déjà présentes dans Pennylane
    for (let i = 0; i < aFaire.length; i++) {
      const a = aFaire[i];
      setProgressionActions({ faites: i, total: aFaire.length, enCours: a.id });
      const r = await executerAction(a);
      if (r === "deja") deja++;
      if (r) {
        nb++;
        // La carte faite disparaît tout de suite : on voit avancer la liste.
        setActions((liste) => liste.filter((x) => x.id !== a.id));
      }
    }
    setProgressionActions(null);
    setActionsEnCours(false);
    // Les documents à signer restent affichés : ils se valident dans leur fenêtre.
    setActions((liste) => liste.filter((x) => x.type === "signature_document"));
    const avecEmail = aFaire.some((a) => a.type === "email");
    const texte = nb === 0
      ? "Je n'ai rien pu enregistrer."
      : nb < aFaire.length
        ? `C'est fait pour ${nb} sur ${aFaire.length}. Le détail du problème est affiché.`
        : avecEmail && aFaire.length === 1 ? "C'est envoyé." : nb > 1 ? `C'est fait, ${nb} éléments traités.` : aFaire.every((a) => a.type === "suppression") ? "C'est supprimé." : "C'est enregistré.";
    const texteFinal = deja ? `${texte} ${deja > 1 ? `${deja} factures étaient déjà dans Pennylane` : "Une facture était déjà dans Pennylane"} : rien à refaire pour ${deja > 1 ? "elles" : "elle"}.` : texte;
    ajouterMessage("assistant", texteFinal);
    if (!silencieux) parler(texteFinal);
    return texteFinal;
  };

  const annulerTout = ({ silencieux = false } = {}) => {
    setActions([]);
    const texte = "D'accord, j'annule.";
    ajouterMessage("assistant", texte);
    if (!silencieux) parler(texte);
    return texte;
  };

  const signalerErreur = (message) => {
    ajouterMessage("assistant", message, { erreur: true });
    changerConversation(false);
    if (!modeTexteRef.current) parler("Désolé, je n'ai pas pu te répondre. Le détail est affiché à l'écran.", { relancer: false });
  };

  // Relances automatiques (« continue ») quand l'assistant n'a pas eu le
  // temps de finir une grosse demande : 3 au plus, puis la main revient.
  const suitesAuto = useRef(0);
  const envoyer = async (texteBrut, { auto = false } = {}) => {
    const texte = String(texteBrut ?? saisie).trim();
    if (!texte || chargement) return;
    if (!auto) suitesAuto.current = 0;
    debloquerSyntheseVocale();
    setSaisie("");
    setDerniereQuestion(texte);

    // Réponse à une proposition en attente (« oui », « oui vas-y tu peux le
    // faire », « non, mets plutôt jeudi ») : traitée sur place. La suite
    // éventuelle de la phrase part ensuite à l'assistant comme nouvelle demande.
    let prefixe = "";
    let historique = [...messages.filter((m) => !m.erreur), { role: "user", content: texte }];
    let avantReponse = () => ajouterMessage("user", texte, auto ? { auto: true } : {});
    // « Oui » alors que la proposition vient d'être validée au bouton : rien
    // à refaire, inutile d'interroger l'assistant (il pourrait s'y perdre).
    if (actions.length === 0) {
      const derniere = [...messages].reverse().find((m) => m.role === "assistant");
      const { sens, reste } = analyserConfirmation(texte);
      if (sens === "oui" && !reste && derniere?.pourAssistant) {
        ajouterMessage("user", texte);
        const rep = "C'est déjà fait.";
        ajouterMessage("assistant", rep);
        parler(rep, { relancer: false });
        changerConversation(false);
        return;
      }
    }
    if (actions.length > 0) {
      const { sens, reste } = analyserConfirmation(texte);
      if (sens === "oui" && (!reste || SUITE_EN_PLUS.test(reste))) {
        ajouterMessage("user", texte);
        if (!reste) { validerTout(); return; }
        setChargement(true);
        prefixe = await validerTout({ silencieux: true });
        historique = [...historique.slice(0, -1), { role: "user", content: "Oui." }, { role: "assistant", content: prefixe }, { role: "user", content: reste }];
        avantReponse = () => {};
      } else if (sens === "non") {
        ajouterMessage("user", texte);
        if (!reste) { annulerTout(); return; }
        // « Non, mets plutôt jeudi » : l'assistant refait sa proposition.
        prefixe = annulerTout({ silencieux: true });
        avantReponse = () => {};
      }
    }

    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      avantReponse();
      setChargement(false);
      signalerErreur("Pas de connexion internet pour le moment : l'assistant a besoin du réseau pour répondre.");
      return;
    }

    historique = historique.map((m) => ({ role: m.role, content: m.pourAssistant ? `${m.content} ${m.pourAssistant}` : m.content }));
    // Propositions toujours affichées : l'assistant doit le savoir pour les
    // corriger plutôt que d'en ajouter une seconde.
    const encoreEnAttente = actions.length > 0 && !prefixe;
    if (encoreEnAttente) {
      const derniere = historique[historique.length - 1];
      derniere.content = `${derniere.content}\n\n(Note de l'application : propositions encore affichées en attente de validation : ${actions.map((a) => `[id ${a.id}] ${a.resume}`).join(" ; ")}. Si l'utilisateur en corrige une, refais la proposition corrigée en indiquant son id dans « remplace » : elle remplacera l'ancienne. S'il les confirme, même avec d'autres mots (« ok tu peux l'envoyer »), appelle confirmer_propositions : l'application les exécute.)`;
    }
    avantReponse();
    setChargement(true);
    try {
      const { reply, actions: recues, suite } = await appelerAssistant(historique);
      // Un appel n'est pas une proposition à valider : bouton « Appeler »
      // dans la réponse, et l'iPhone demande lui-même confirmation.
      // L'assistant a reconnu une confirmation dite autrement (« ok tu peux
      // l'envoyer ») : on valide exactement comme avec le bouton.
      if ((Array.isArray(recues) ? recues : []).some((a) => a.type === "confirmer") && actions.length > 0) {
        setChargement(false);
        validerTout();
        return;
      }
      const appel = (Array.isArray(recues) ? recues : []).find((a) => a.type === "appel" && a.item?.numero);
      // Consignes à retenir : enregistrées tout de suite, sans validation.
      const memoires = (Array.isArray(recues) ? recues : []).filter((a) => a.type === "memoire");
      if (memoires.length && onMemoire) onMemoire(memoires);
      const nouvelles = (Array.isArray(recues) ? recues : []).filter((a) => a.type !== "appel" && a.type !== "confirmer" && a.type !== "memoire");
      ajouterMessage("assistant", reply, appel ? { appel: appel.item } : {});
      if (nouvelles.length > 0) setActions((liste) => [...liste.filter((a) => !nouvelles.some((n) => memeCreneau(a, n))), ...nouvelles]);
      setChargement(false);
      // Demande pas finie faute de temps : on relance tout seul, sans parler
      // entre deux (le point d'étape reste écrit dans la conversation).
      if (suite && !appel && suitesAuto.current < 3) {
        suitesAuto.current += 1;
        setTimeout(() => envoyerRef.current?.("Continue", { auto: true }), 400);
        return;
      }
      if (suite && !appel) ajouterMessage("assistant", "Je m'arrête là pour l'instant (ça fait déjà plusieurs minutes de recherche). Dis-moi « continue » si tu veux que je poursuive.");
      if (appel) {
        // La conversation à la voix s'arrête : on passe au téléphone.
        changerConversation(false);
        const composer = () => { try { window.location.href = "tel:" + appel.item.numero; } catch (_e) { /* le bouton reste là */ } };
        if (voixActive && syntheseDispo) { setParle(true); setTimeout(() => lireAVoixHaute(prefixe ? `${prefixe} ${reply}` : reply, () => { setParle(false); composer(); }), 250); }
        else composer();
      } else {
        // Fin de conversation (« merci », « bonne soirée ») : l'assistant
        // répond, puis le micro s'arrête de lui-même.
        const fin = estFinDeConversation(texte, reply) && nouvelles.length === 0;
        if (fin) changerConversation(false);
        parler(prefixe ? `${prefixe} ${reply}` : reply, { relancer: !fin });
      }
    } catch (e) {
      setChargement(false);
      signalerErreur(String(e?.message || e));
    }
  };
  envoyerRef.current = envoyer;

  // Question dictée avec le bouton micro flottant, depuis un autre onglet.
  // Le numéro de la demande évite de l'envoyer deux fois. En mode vocal, la
  // conversation continue ensuite à la voix.
  const demandeTraitee = useRef(null);
  useEffect(() => {
    if (!texteAEnvoyer || demandeTraitee.current === texteAEnvoyer.id) return;
    demandeTraitee.current = texteAEnvoyer.id;
    onTexteEnvoye?.();
    changerConversation(true);
    envoyerRef.current?.(texteAEnvoyer.texte);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [texteAEnvoyer]);

  // Lance l'écoute. auto = reprise automatique après une réponse (sans geste
  // de l'utilisateur) : si le navigateur la refuse, le bouton clignote pour
  // inviter à appuyer, et le silence met fin à la conversation sans message.
  const ecouter = ({ auto = false } = {}) => {
    if (!Reconnaissance) return;
    if (!auto) {
      arreterLecture();
      setParle(false);
      debloquerSyntheseVocale();
      setAttenteAppui(false);
      if (ecouteRef.current) {
        // Appui pendant l'écoute : on envoie tout de suite ce qui a été dit.
        reconnaissanceRef.current?.envoyer();
        return;
      }
      // Demande dictée : la conversation continue à la voix (le micro se
      // rouvre après la réponse), que la conversation soit affichée ou non.
      changerConversation(true);
    } else if (!conversationRef.current || ecouteRef.current) {
      return;
    }

    setInfoMicro("");
    setTranscription("");
    transcriptionRef.current = "";
    let refusee = false;
    // Une réponse est attendue (proposition à valider, question posée) :
    // on laisse largement le temps de réfléchir avant de couper le micro.
    const derniere = [...(messagesRef.current || [])].reverse().find((m) => m.role === "assistant");
    const reponseAttendue = (actionsRef.current || []).length > 0 || /\?\s*$/.test(String(derniere?.content || "").trim());
    try {
      reveillerAssistant();
      libererAudio();
      reconnaissanceRef.current = ecoutePatiente(Reconnaissance, {
        patience: auto ? (reponseAttendue ? 25000 : 15000) : 10000,
        onDebut: () => { ecouteRef.current = true; setEcoute(true); },
        onPartiel: (texte) => {
          transcriptionRef.current = texte;
          setTranscription(texte);
          if (modeTexteRef.current) setSaisie(texte);
        },
        onErreur: (erreur) => {
          if (erreur === "audio-capture") setInfoMicro("Le micro ne reçoit aucun son : il est peut-être pris par une autre appli (GPS, appel, Bluetooth de la voiture). Réessaie dans un instant.");
          if (erreur === "network") setInfoMicro("La dictée a besoin du réseau : pas de connexion pour le moment.");
          if (erreur === "not-allowed" || erreur === "service-not-allowed") {
            if (auto) {
              refusee = true;
            } else {
              setInfoMicro("Le micro est bloqué : autorise-le pour ce site dans les réglages du navigateur.");
              changerConversation(false);
            }
          }
        },
        onFin: (texte, erreur) => {
          ecouteRef.current = false;
          setEcoute(false);
          transcriptionRef.current = "";
          if (texte) {
            envoyerRef.current?.(texte);
          } else if (refusee) {
            setAttenteAppui(true);
          } else if (erreur === "sourd") {
            // Micro ouvert mais rien reçu, même après l'avoir rouvert : un
            // appui sur le bouton démarre une écoute neuve, qui passe mieux.
            setInfoMicro("Je ne t'entends pas : appuie sur le micro pour répondre. En voiture, le Bluetooth met parfois un moment à donner le micro.");
            changerConversation(false);
            setAttenteAppui(true);
          } else {
            if (!auto && !erreur) setInfoMicro("Je n'ai rien entendu, réessaie.");
            // Silence : la conversation se met en veille. Si une réponse
            // était attendue, le bouton invite à reprendre là où on en était.
            changerConversation(false);
            if (auto && reponseAttendue) {
              setAttenteAppui(true);
              if (!erreur) setInfoMicro("Je n'ai rien compris : appuie sur le micro pour répondre, ou valide avec les boutons.");
            }
          }
        },
      });
    } catch (e) {
      ecouteRef.current = false;
      setEcoute(false);
      if (auto) setAttenteAppui(true);
    }
  };
  ecouterRef.current = ecouter;

  const terminerConversation = () => {
    changerConversation(false);
    setAttenteAppui(false);
    arreterLecture();
    setParle(false);
    reconnaissanceRef.current?.annuler?.();
  };

  const nouvelleConversation = () => {
    terminerConversation();
    setMessages([]);
    setActions([]);
    setDerniereQuestion("");
  };

  // Appui sur le grand bouton du mode vocal : pendant une réponse, on coupe
  // la parole et on écoute aussitôt.
  const appuiGrandBouton = () => {
    if (chargement) return;
    ecouter();
  };

  const etat = ecoute ? "ecoute" : chargement ? "reflexion" : parle ? "parole" : attenteAppui ? "attente" : "veille";
  const libelleEtat = {
    ecoute: transcription ? "Je t'écoute… (appuie pour envoyer)" : "Je t'écoute…",
    reflexion: "Je réfléchis…",
    parole: "Je te réponds…",
    attente: "Appuie pour répondre",
    veille: Reconnaissance ? "Appuie pour parler" : "La reconnaissance vocale n'est pas disponible sur ce navigateur",
  }[etat];
  const derniereReponse = [...messages].reverse().find((m) => m.role === "assistant");
  const derniereErreur = derniereReponse && derniereReponse.erreur ? derniereReponse.content : "";

  // Chaque proposition dans sa propre carte, comme le reste de l'appli.
  const [apercusOuverts, setApercusOuverts] = useState({});
  const LIBELLES_ACTION = {
    email: "E-mail", planning: "Planning", planning_fait: "Intervention faite", devis_a_faire: "Devis à faire",
    devis_a_faire_maj: "Prix fournisseur", classer_pj: "Rangement OneDrive", regle: "Règle de classement",
    dossier: "Dossier OneDrive", signature_document: "Document à signer", pennylane_fournisseur: "Pennylane", debrief_valider: "Débrief", suppression: "Suppression", suppression_onedrive: "Suppression OneDrive", suppression_email: "Suppression e-mails", habitude: "À retenir",
    fluide: "Fluide frigorigène",
  };
  const ICONES_ACTION = { signature_document: "edit", habitude: "assistant", email: "mail", suppression: "trash", suppression_onedrive: "trash", suppression_email: "trash", planning: "calendar", planning_fait: "check", devis_a_faire: "quote", devis_a_faire_maj: "quote", classer_pj: "folder", dossier: "folder", pennylane_fournisseur: "invoice", fluide: "bouteille" };
  const detailsEmail = (a) => {
    const it = a.item || {};
    const pj = [
      ...(Array.isArray(it.pieces_jointes) ? it.pieces_jointes.map((x) => x?.nom) : []),
      it.rapport?.nom, it.contrat?.nom,
    ].filter(Boolean);
    let objet = it.objet || "";
    if (!objet) { const m = String(a.resume || "").match(/«\s*([^»]+?)\s*»/); if (m) objet = m[1]; }
    if (!pj.length) { const m = String(a.resume || "").match(/pièces? jointes? : (.+)$/); if (m) pj.push(...m[1].split(", ")); }
    let dest = it.a || "";
    if (!dest) { const m = String(a.resume || "").match(/E-mail à (\S+@\S+?|[^—]+?) —/); if (m) dest = m[1].trim(); }
    return { dest, objet, pj };
  };
  // Destinataire d'un mail fournisseur choisi dans la liste (ou saisi).
  const fournisseursAvecMail = [...fournisseurs].filter((f) => ADRESSE_MAIL_VALIDE.test(String(f.email || "").trim()))
    .sort((x, y) => String(x.nom || "").localeCompare(String(y.nom || ""), "fr"));
  const [adresseLibre, setAdresseLibre] = useState({}); // id action → saisie en cours
  const changerDestinataire = (id, adresse) => {
    const f = fournisseursAvecMail.find((x) => x.email.trim().toLowerCase() === String(adresse).trim().toLowerCase());
    setActions((liste) => liste.map((a) => {
      if (a.id !== id) return a;
      const objet = a.item?.objet || "";
      const resume = `E-mail à ${f ? `${f.nom} (${adresse})` : adresse || "un fournisseur à choisir"} — « ${objet || "sans objet"} »`;
      return { ...a, item: { ...a.item, a: String(adresse).trim() }, resume };
    }));
  };
  const carteActions = actions.length > 0 && (
    <div className="assistant-actions-liste">
      <div className="assistant-actions-titre">À valider{actions.length > 1 ? ` · ${actions.length}` : ""}</div>
      {/* En haut de la liste et collée en haut de l'écran : visible pendant tout l'envoi. */}
      {progressionDetail
        ? <BarreProgression collante faites={progressionDetail.faites} total={progressionDetail.total} libelle={progressionDetail.libelle} />
        : progressionActions && <BarreProgression collante faites={progressionActions.faites} total={progressionActions.total} />}
      {actions.map((a) => {
        const mail = a.type === "email" ? detailsEmail(a) : null;
        const ouvert = !!apercusOuverts[a.id];
        const long = String(a.apercu || "").split("\n").length > 7 || String(a.apercu || "").length > 360;
        return (
        <div key={a.id} className={"card assistant-action-carte" + (a.type === "suppression" || a.type === "suppression_onedrive" || a.type === "suppression_email" ? " danger" : "") + (progressionActions?.enCours === a.id ? " en-cours" : "")}>
          <div className="assistant-action-tete">
            <span className="assistant-action-type"><Icon name={ICONES_ACTION[a.type] || "check"} size={13} /> {LIBELLES_ACTION[a.type] || "Proposition"}</span>
          </div>
          {mail && a.item?.fournisseur ? (
            <div className="assistant-action-mail">
              <label className="assistant-choix-fournisseur">
                <span>Fournisseur</span>
                <select
                  value={adresseLibre[a.id] !== undefined ? "__autre__" : (a.item?.a || "")}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === "__autre__") { setAdresseLibre((o) => ({ ...o, [a.id]: a.item?.a || "" })); return; }
                    setAdresseLibre((o) => { const n = { ...o }; delete n[a.id]; return n; });
                    changerDestinataire(a.id, v);
                  }}
                  disabled={actionsEnCours}
                >
                  <option value="">— Choisir le fournisseur —</option>
                  {fournisseursAvecMail.map((f) => <option key={f.id || f.email} value={f.email.trim()}>{f.nom} — {f.email.trim()}</option>)}
                  {a.item?.a && !fournisseursAvecMail.some((f) => f.email.trim().toLowerCase() === a.item.a.toLowerCase()) && <option value={a.item.a}>{a.item.a}</option>}
                  <option value="__autre__">Autre adresse…</option>
                </select>
              </label>
              {adresseLibre[a.id] !== undefined && (
                <input
                  type="email"
                  className="assistant-adresse-libre"
                  placeholder="adresse@fournisseur.fr"
                  value={adresseLibre[a.id]}
                  onChange={(e) => { const v = e.target.value; setAdresseLibre((o) => ({ ...o, [a.id]: v })); changerDestinataire(a.id, v); }}
                />
              )}
              {fournisseursAvecMail.length === 0 && <div className="hint">Aucun fournisseur avec une adresse e-mail : ajoute-les dans l'onglet Fournisseurs.</div>}
              {mail.objet && <div className="assistant-action-sous">{mail.objet}</div>}
              {mail.pj.length > 0 && (
                <div className="assistant-action-pj">
                  {mail.pj.map((n) => <span key={n} className="assistant-pj"><Icon name="report" size={12} /> {n}</span>)}
                </div>
              )}
            </div>
          ) : mail && mail.dest ? (
            <div className="assistant-action-mail">
              <div className="assistant-action-titre">{mail.dest}</div>
              {mail.objet && <div className="assistant-action-sous">{mail.objet}</div>}
              {mail.pj.length > 0 && (
                <div className="assistant-action-pj">
                  {mail.pj.map((n) => <span key={n} className="assistant-pj"><Icon name="report" size={12} /> {n}</span>)}
                </div>
              )}
            </div>
          ) : (
            <div className="assistant-action-titre">{a.resume}</div>
          )}
          {a.apercu && (
            <>
              <div className={"assistant-action-apercu" + (long && !ouvert ? " replie" : "")}>{a.apercu}</div>
              {long && (
                <button type="button" className="assistant-action-voir" onClick={() => setApercusOuverts((o) => ({ ...o, [a.id]: !ouvert }))}>
                  {ouvert ? "Réduire" : a.type === "email" ? "Lire tout le mail" : "Tout afficher"}
                </button>
              )}
            </>
          )}
          <div className="assistant-action-boutons">
            <button className="btn-ghost small" onClick={() => annulerAction(a)} disabled={actionsEnCours}>Annuler</button>
            <button className={"btn-small " + (a.type === "suppression" ? "btn-supprime" : "btn-valide")} onClick={() => validerAction(a)} disabled={actionsEnCours || (a.type === "email" && a.item?.fournisseur && !ADRESSE_MAIL_VALIDE.test(String(a.item?.a || "").trim()))}>
              <Icon name={a.type === "email" ? "send" : a.type === "suppression" ? "trash" : a.type === "signature_document" ? "edit" : "check"} size={13} /> {a.type === "email" ? (actionsEnCours ? "Envoi…" : "Envoyer") : a.type === "suppression" ? "Supprimer" : a.type === "signature_document" ? "Ouvrir et signer" : "Valider"}
            </button>
          </div>
        </div>
        );
      })}
      {aSigner && (
        <SignerDocument
          action={aSigner}
          settings={settings}
          onFermer={() => setASigner(null)}
          onTermine={(texte) => {
            setActions((liste) => liste.filter((x) => x.id !== aSigner.id));
            setASigner(null);
            ajouterMessage("assistant", texte, { pourAssistant: "(Signé et envoyé par l'utilisateur depuis la fenêtre de signature.)" });
          }}
        />
      )}
      {!progressionActions && actions.length > 1 && (
        <button className="btn-primary assistant-tout-valider" onClick={validerTout} disabled={actionsEnCours}>Tout valider ({actions.length})</button>
      )}
    </div>
  );

  return (
    <div className={"assistant" + (modeTexte ? "" : " assistant-mode-vocal")}>
      <header className="page-head row-between">
        <div>
          <h1>Assistant</h1>
          <p>{modeTexte ? "Pose une question ou donne une consigne, à l'écrit ou à la voix" : "Parle-lui comme à ta secrétaire"}</p>
        </div>
        <div className="assistant-head-actions">
          <button className="btn-ghost small" onClick={basculerMode}>
            {modeTexte ? <><Icon name="mic" size={15} /> Mode vocal</> : "Afficher la conversation"}
          </button>
          {syntheseDispo && (
            <button className="btn-ghost small" onClick={basculerVoix} title={voixActive ? "Couper la voix" : "Activer la voix"}>
              <Icon name={voixActive ? "volume" : "volumeOff"} size={16} /> {voixActive ? "Voix activée" : "Voix coupée"}
            </button>
          )}
          {modeTexte && messages.length > 0 && (
            <button className="btn-ghost small" onClick={nouvelleConversation}>Nouvelle conversation</button>
          )}
        </div>
      </header>

      <CarteDebrief />

      {!modeTexte && (
        <div className="vocal">
          <div className="vocal-zone">
            <div className={"vocal-etat vocal-etat-" + etat}>{libelleEtat}</div>
            <div className="vocal-texte">
              {etat === "ecoute" ? transcription : derniereQuestion ? `« ${derniereQuestion} »` : ""}
            </div>
            <button
              className={"vocal-bouton vocal-bouton-" + etat}
              onClick={appuiGrandBouton}
              disabled={!Reconnaissance || chargement}
              aria-label={etat === "ecoute" ? "Arrêter l'écoute" : "Parler à l'assistant"}
            >
              <span className="vocal-onde" />
              <Icon name={etat === "parole" ? "volume" : "mic"} size={52} />
            </button>
            <div className="vocal-sous-bouton">
              {conversation || etat === "attente" ? (
                <button className="vocal-lien" onClick={terminerConversation}>Terminer la conversation</button>
              ) : messages.length === 0 ? (
                <button className="vocal-lien" onClick={() => { changerConversation(true); envoyer(SUGGESTIONS_ASSISTANT[0]); }}>
                  Ou appuie ici pour ton briefing du jour
                </button>
              ) : (
                <button className="vocal-lien" onClick={nouvelleConversation}>Nouvelle conversation</button>
              )}
            </div>
            {infoMicro && <div className="vocal-info">{infoMicro}</div>}
            {derniereErreur && etat !== "reflexion" && (
              <div className="vocal-erreur"><Icon name="alert" size={14} /> {derniereErreur}</div>
            )}
            {!voixActive && derniereReponse && !derniereReponse.erreur && etat !== "reflexion" && (
              <div className="vocal-reponse-ecrite">{derniereReponse.content}</div>
            )}
          </div>
          {carteActions}
        </div>
      )}

      {modeTexte && (
        <>
          <div className="assistant-fil">
            {messages.length === 0 && (
              <div className="card assistant-accueil">
                <div className="assistant-bonjour-tete">
                  <AvatarAssistant grand />
                  <div>
                    <h3 className="assistant-bonjour">{salutation()}{prenom ? " " + prenom : ""} !</h3>
                    <div className="assistant-bonjour-sous">Qu'est-ce que je peux faire pour toi ?</div>
                  </div>
                </div>
                <p>Je peux consulter ton planning, tes rappels, tes clients, tes rapports, tes devis et ta facturation, et ajouter des rappels, des interventions ou des devis à faire après ta validation.</p>
                <div className="assistant-suggestions">
                  {SUGGESTIONS_ASSISTANT.map((s, i) => (
                    <button key={s} className="assistant-suggestion" onClick={() => envoyer(s)}><Icon name={SUGGESTIONS_ICONES[i] || "assistant"} size={15} /> {s}</button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((m, i) => {
              const bulle = (
              <div key={m.id} className={"assistant-bulle " + (m.role === "user" ? "bulle-moi" : "bulle-assistant") + (m.erreur ? " bulle-erreur" : "") + (m.auto ? " bulle-auto" : "")}>
                {m.erreur && <span className="bulle-icone"><Icon name="alert" size={14} /></span>}<TexteBulle texte={m.content} />
                {m.appel && (
                  <a className="bulle-appeler" href={"tel:" + m.appel.numero}>
                    <Icon name="phone" size={15} /> Appeler {m.appel.nom || numeroLisibleApp(m.appel.numero)}
                    {m.appel.nom && <span>{numeroLisibleApp(m.appel.numero)}</span>}
                  </a>
                )}
                {m.role === "assistant" && !m.erreur && syntheseDispo && (
                  <button className="bulle-ecouter" onClick={() => { syntheseVocaleDebloquee = true; debloquerAudio(); lireAVoixHaute(m.content); }} title="Écouter cette réponse">
                    <Icon name="volume" size={13} /> Écouter
                  </button>
                )}
              </div>
              );
              if (m.auto) return bulle;
              // Avatar sur la dernière réponse d'une suite, heure sous chaque bulle.
              const suivant = messages[i + 1];
              const avatar = m.role === "assistant" && (!suivant || suivant.role !== "assistant" || suivant.auto);
              return (
                <div key={m.id} className={"assistant-ligne " + (m.role === "user" ? "ligne-moi" : "ligne-assistant")}>
                  {m.role === "assistant" && (avatar ? <AvatarAssistant /> : <span className="assistant-avatar-vide" />)}
                  <div className="assistant-ligne-corps">
                    {bulle}
                    {m.le && <span className="assistant-heure">{heureMessage(m.le)}</span>}
                  </div>
                </div>
              );
            })}

            {!chargement && messages.length > 0 && messages[messages.length - 1].role === "user" && !messages[messages.length - 1].auto && (
              <div className="assistant-reprise">
                <span>Ta dernière demande est restée sans réponse (application fermée ou réseau coupé).</span>
                <button className="btn-primary small" onClick={() => {
                  const texte = messages[messages.length - 1].content;
                  setMessages((ms) => ms.slice(0, -1));
                  setTimeout(() => envoyerRef.current?.(texte), 0);
                }}>Reprendre</button>
              </div>
            )}
            {chargement && (
              <div className="assistant-ligne ligne-assistant">
                <AvatarAssistant />
                <div className="assistant-ligne-corps">
                  <div className="assistant-bulle bulle-assistant assistant-attente"><span /><span /><span /></div>
                  <span className="assistant-heure">Je regarde ça…</span>
                </div>
              </div>
            )}
            {carteActions}
            <div ref={finRef} className="assistant-fin" />
          </div>

          <div className="assistant-saisie">
            {infoMicro && <div className="hint assistant-info-micro">{infoMicro}</div>}
            <div className={"assistant-saisie-ligne" + (ecoute ? " en-ecoute" : "") + (saisie.trim() ? " a-texte" : "")}>
              <textarea
                ref={saisieRef}
                rows={1}
                value={saisie}
                onChange={(e) => setSaisie(e.target.value)}
                onFocus={() => {
                  // On passe au clavier : plus de reprise automatique du micro.
                  if (conversationRef.current || ecouteRef.current) {
                    changerConversation(false);
                    setAttenteAppui(false);
                    if (ecouteRef.current) reconnaissanceRef.current?.annuler?.();
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); envoyer(); }
                }}
                placeholder={ecoute ? "Je t'écoute…" : "Écris ou parle…"}
              />
              {Reconnaissance && (
                <button
                  className={"assistant-micro" + (ecoute ? " en-ecoute" : "")}
                  onClick={() => ecouter()}
                  disabled={chargement}
                  aria-label={ecoute ? "Arrêter l'écoute" : "Parler à l'assistant"}
                  title={ecoute ? "Arrêter l'écoute" : "Parler à l'assistant"}
                >
                  <Icon name="mic" size={22} />
                </button>
              )}
              <button className="assistant-envoyer" onClick={() => envoyer()} disabled={chargement || !saisie.trim()} aria-label="Envoyer" title="Envoyer">
                <Icon name="send" size={20} />
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/* ---------- Rappels ---------- */
function Rappels({ planning, clients, showForm, setShowForm, onAdd, onToggle, onToggleRappel, onDelete }) {
  const items = planning.filter((p) => p.rappel && p.categorie !== "intervention");
  const grouped = items.reduce((acc, p) => {
    (acc[p.date] = acc[p.date] || []).push(p);
    return acc;
  }, {});
  const dates = Object.keys(grouped).sort();
  const [editingTask, setEditingTask] = useState(null);

  const openNewForm = () => { setEditingTask(null); setShowForm(!showForm || !!editingTask); };
  const openEditForm = (task) => { setEditingTask(task); setShowForm(true); };
  const closeForm = () => { setShowForm(false); setEditingTask(null); };
  const formulaireRef = useRef(null);
  useEffect(() => {
    if (showForm && editingTask) formulaireRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [showForm, editingTask]);

  return (
    <div>
      <header className="page-head row-between">
        <div>
          <h1>Rappels</h1>
          <p>Toutes les tâches avec un rappel actif, jour par jour</p>
        </div>
        <button className="btn-primary" onClick={openNewForm}>
          <Icon name="plus" size={16} /> Nouveau rappel
        </button>
      </header>

      {showForm && (
        <div ref={formulaireRef} className="ancre-formulaire">
        <TaskForm
          key={editingTask?.id || "nouveau"}
          clients={clients}
          editingTask={editingTask}
          onCancel={closeForm}
          onSubmit={(t) => { onAdd(t); closeForm(); }}
          forceCategorie="relance"
          hideRappelToggle
          submitLabel={editingTask ? "Enregistrer les modifications" : "Ajouter le rappel"}
        />
        </div>
      )}

      {dates.length === 0 && (
        <section className="card">
          <p className="empty">Aucun rappel programmé.</p>
        </section>
      )}

      {dates.map((date) => (
        <section key={date} className="card planning-day">
          <h3>{new Date(date).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" })}</h3>
          <ul className="list">
            {grouped[date].map((p) => (
              <li key={p.id} className={"row" + (p.fait ? " done" : "")}>
                <button className={"check-circle" + (p.fait ? " checked" : "")} onClick={() => onToggle(p.id)}>
                  {p.fait && <Icon name="check" size={13} />}
                </button>
                <div className="grow">
                  <div className="row-title">{p.titre}</div>
                  <div className="row-sub">{nomAffiche(p.client, clients)} {p.heure !== "—" && `· ${p.heure}`}</div>
                </div>
                <span className="groupe-modifier">
                  <button type="button" className="btn-action modifier" onClick={() => openEditForm(p)}>
                    <Icon name="edit" size={15} /> Modifier
                  </button>
                  <DeleteButton onConfirm={() => onDelete(p.id)} label={<span className="libelle-bouton">Supprimer</span>} />
                </span>
                <button className="pill pill-clickable pill-warm" onClick={() => onToggleRappel(p.id)}>
                  <Icon name="bell" size={13} /> Désactiver le rappel
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/* ---------- Notifications push ----------
   Deux envois par jour, aux heures choisies ici (8h et 19h par défaut, heure
   de Paris) : la journée le matin, le lendemain le soir. Techniquement : le navigateur crée un abonnement
   auprès de son propre service de notification (Apple, Google…), on
   l'enregistre dans Supabase, et la fonction « notifications » envoie les
   résumés. La clé de l'application est fournie par cette fonction. */

async function appelerNotifications(action, extra = {}) {
  const { data, error } = await invoquerFonction("notifications", { action, ...extra });
  if (error) {
    let detail = error.message;
    try {
      if (error.context?.status === 404) detail = "La fonction « notifications » n'est pas encore déployée dans Supabase.";
      else if (error.context && typeof error.context.json === "function") {
        const body = await error.context.json();
        if (body?.error) detail = body.error;
      }
    } catch (_e) { /* message par défaut */ }
    throw new Error(detail);
  }
  if (!data?.ok) throw new Error(data?.error || "Réponse inattendue.");
  return data;
}

// La clé publique est transmise au format base64 « URL-safe » : le navigateur
// exige, lui, un tableau d'octets.
function base64UrlEnOctets(base64) {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const normalise = (base64 + padding).replace(/-/g, "+").replace(/_/g, "/");
  const brut = window.atob(normalise);
  return Uint8Array.from([...brut].map((c) => c.charCodeAt(0)));
}

function memesOctets(a, b) {
  if (!a || !b) return false;
  const x = new Uint8Array(a), y = new Uint8Array(b);
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

// Sur iPhone, les notifications n'existent que si l'application a été ajoutée
// à l'écran d'accueil puis lancée depuis son icône : dans un onglet Safari,
// l'interface de notification n'est tout simplement pas disponible.
function estSurIphoneHorsEcranAccueil() {
  const ua = navigator.userAgent || "";
  const estApple = /iPad|iPhone|iPod/.test(ua);
  const estInstallee = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  return estApple && !estInstallee;
}

function notificationsDisponibles() {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

async function activerNotifications() {
  if (estSurIphoneHorsEcranAccueil()) {
    throw new Error("Sur iPhone, ajoutez d'abord TECHNI-PAC à l'écran d'accueil (bouton Partager → « Sur l'écran d'accueil »), puis rouvrez l'application depuis son icône.");
  }
  if (!notificationsDisponibles()) {
    throw new Error("Cet appareil ou ce navigateur ne gère pas les notifications.");
  }

  // Sur iPhone, la demande d'autorisation doit partir tout de suite après
  // l'appui sur le bouton : on la fait avant tout échange avec le serveur.
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    throw new Error("Notifications refusées. Tu peux les réautoriser dans les réglages du téléphone (Notifications → TECHNI-PAC).");
  }

  const { cle } = await appelerNotifications("cle_publique");
  const cleOctets = base64UrlEnOctets(cle);

  const registration = await navigator.serviceWorker.register("/sw.js");
  await navigator.serviceWorker.ready;

  let abonnement = await registration.pushManager.getSubscription();
  // Un ancien abonnement créé avec une autre clé ne recevrait rien.
  if (abonnement && !memesOctets(abonnement.options?.applicationServerKey, cleOctets)) {
    await supabase.from("push_subscriptions").delete().eq("endpoint", abonnement.endpoint);
    await abonnement.unsubscribe();
    abonnement = null;
  }
  if (!abonnement) {
    abonnement = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: cleOctets });
  }

  const infos = abonnement.toJSON();
  const { data: auth } = await supabase.auth.getUser();
  const { error } = await supabase.from("push_subscriptions").upsert(
    {
      user_id: auth?.user?.id || null,
      endpoint: infos.endpoint,
      p256dh: infos.keys.p256dh,
      auth: infos.keys.auth,
      appareil: navigator.userAgent.slice(0, 120),
    },
    { onConflict: "endpoint" }
  );
  if (error) {
    if (/push_subscriptions/.test(error.message)) throw new Error("La table des notifications n'existe pas encore : lance le script SQL des notifications dans Supabase.");
    throw new Error(error.message);
  }
  return infos.endpoint;
}

async function desactiverNotifications() {
  const registration = await navigator.serviceWorker.getRegistration();
  const abonnement = registration ? await registration.pushManager.getSubscription() : null;
  if (abonnement) {
    await supabase.from("push_subscriptions").delete().eq("endpoint", abonnement.endpoint);
    await abonnement.unsubscribe();
  }
}

async function abonnementActuel() {
  if (!notificationsDisponibles()) return null;
  if (Notification.permission !== "granted") return null;
  const registration = await navigator.serviceWorker.getRegistration();
  if (!registration) return null;
  return await registration.pushManager.getSubscription();
}

const HEURES_NOTIF_DEFAUT = { matin: "08:00", soir: "19:00" };

// Créneaux proposés, de quart d'heure en quart d'heure (la fonction est
// réveillée toutes les 15 minutes).
function quartsDHeure(debut, fin) {
  const liste = [];
  for (let m = debut * 60; m <= fin * 60; m += 15) liste.push(`${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
  return liste;
}
const HEURES_MATIN = quartsDHeure(5, 12);
const HEURES_SOIR = quartsDHeure(15, 22);
const afficherHeure = (hhmm) => hhmm.replace(":", "h").replace(/^0/, "").replace(/h00$/, "h");

function NotificationsSection({ heures, onChangeHeures }) {
  const matin = heures?.matin === "" ? "" : heures?.matin || HEURES_NOTIF_DEFAUT.matin;
  const soir = heures?.soir === "" ? "" : heures?.soir || HEURES_NOTIF_DEFAUT.soir;
  // Délai du rappel avant une intervention (en minutes, « » = pas de rappel).
  const avance = heures?.avanceRappel === "" ? "" : String(heures?.avanceRappel ?? 30);
  const debrief = heures?.debrief === "" ? "" : heures?.debrief || "06:30";
  const debriefAuto = heures?.debriefAuto === true;
  const [actif, setActif] = useState(false);
  const [enCours, setEnCours] = useState(false);
  const [message, setMessage] = useState(null);

  useEffect(() => {
    abonnementActuel().then((ab) => setActif(!!ab)).catch(() => setActif(false));
  }, []);

  const lancer = async (travail, reussite) => {
    setEnCours(true);
    setMessage(null);
    try {
      await travail();
      setMessage({ type: "ok", texte: reussite });
    } catch (e) {
      setMessage({ type: "erreur", texte: String(e.message || e) });
    }
    setEnCours(false);
  };

  const activer = () => lancer(async () => {
    const endpoint = await activerNotifications();
    setActif(true);
    await appelerNotifications("test", { endpoint });
  }, "Notifications activées : une notification d'essai vient d'être envoyée sur cet appareil.");

  const tester = () => lancer(async () => {
    const ab = await abonnementActuel();
    if (!ab) throw new Error("Cet appareil n'est plus abonné : réactive les notifications.");
    await appelerNotifications("test", { endpoint: ab.endpoint });
  }, "Notification d'essai envoyée. Elle arrive en quelques secondes.");

  const desactiver = () => lancer(async () => {
    await desactiverNotifications();
    setActif(false);
  }, "Notifications désactivées sur cet appareil.");

  return (
    <section className="card">
      <h3>Notifications sur le téléphone</h3>
      <p className="hint">
        Le matin, le résumé de ta journée (interventions, rappels, devis à faire). Le soir, ce qui t'attend demain, les
        rappels en retard et les interventions à marquer « fait » (rien n'est envoyé le soir s'il n'y a rien à dire).
        Chaque tâche avec « Rappel actif » t'envoie aussi sa propre notification : avant l'heure pour une intervention
        (avec l'adresse et le téléphone), à l'heure pour un rappel. Chaque matin, l'assistant prépare aussi ton débrief
        administratif (mails reçus, factures fournisseurs), à écouter avec Siri : « fais-moi le point ».
        L'activation se fait appareil par appareil. Sur iPhone, l'application doit être ouverte depuis son icône sur
        l'écran d'accueil.
      </p>

      <div className="notif-heures">
        <label>Résumé du matin
          <select value={matin} onChange={(e) => onChangeHeures({ matin: e.target.value })}>
            {HEURES_MATIN.map((h) => <option key={h} value={h}>{afficherHeure(h)}</option>)}
            <option value="">Pas de résumé le matin</option>
          </select>
        </label>
        <label>Résumé du soir
          <select value={soir} onChange={(e) => onChangeHeures({ soir: e.target.value })}>
            {HEURES_SOIR.map((h) => <option key={h} value={h}>{afficherHeure(h)}</option>)}
            <option value="">Pas de résumé le soir</option>
          </select>
        </label>
        <label className="grid-full">Rappel avant une intervention <span className="hint-inline">(si « Rappel actif »)</span>
          <select value={avance} onChange={(e) => onChangeHeures({ avanceRappel: e.target.value === "" ? "" : Number(e.target.value) })}>
            {[[15, "15 min avant"], [30, "30 min avant"], [45, "45 min avant"], [60, "1 h avant"], [90, "1 h 30 avant"], [120, "2 h avant"]].map(([v, l]) => <option key={v} value={String(v)}>{l}</option>)}
            <option value="">Pas de notification</option>
          </select>
        </label>
        <label>Débrief administratif <span className="hint-inline">(mails et factures)</span>
          <select value={debrief} onChange={(e) => onChangeHeures({ debrief: e.target.value })}>
            {quartsDHeure(5, 9).map((h) => <option key={h} value={h}>{afficherHeure(h)}</option>)}
            <option value="">Pas de débrief</option>
          </select>
        </label>
        <label className="check-inline grid-full">
          <input type="checkbox" checked={debriefAuto} onChange={(e) => onChangeHeures({ debriefAuto: e.target.checked })} />
          Ranger les factures fournisseurs automatiquement (OneDrive et Pennylane, sans validation)
        </label>
        <p className="hint grid-full">
          {debriefAuto
            ? "Mode automatique : le débrief range lui-même les factures fournisseurs et te dit ce qu'il a fait. Les mails des clients restent toujours à ta décision."
            : "Semaine de test : le débrief te propose le rangement des factures fournisseurs, tu valides. Coche la case quand tu es sûr qu'il range bien."}
        </p>
      </div>
      <p className="hint">Les heures valent pour tous tes appareils. Pense à enregistrer en bas de la page.</p>

      {message && (
        <div className={"entretien-annuel-badge " + (message.type === "ok" ? "ok" : "late")}>
          <Icon name={message.type === "ok" ? "check" : "alert"} size={14} /> {message.texte}
        </div>
      )}

      <div className="notif-actions">
        {actif ? (
          <>
            <span className="pill pill-ok"><Icon name="check" size={13} /> Activées sur cet appareil</span>
            <button className="btn-ghost small" onClick={tester} disabled={enCours}><Icon name="bell" size={14} /> Envoyer un essai</button>
            <button className="btn-ghost small" onClick={desactiver} disabled={enCours}>Désactiver</button>
          </>
        ) : (
          <button className="btn-primary" onClick={activer} disabled={enCours}>
            <Icon name="bell" size={16} /> {enCours ? "Activation en cours..." : "Activer les notifications"}
          </button>
        )}
      </div>
    </section>
  );
}

/* ---------- Connexion Gmail (Paramètres) ----------
   La connexion passe par la fonction Supabase « gmail-connexion » : Google
   renvoie vers elle, elle enregistre l'accès côté serveur, puis ramène ici.
   Le code d'accès n'est jamais visible dans le navigateur. */
async function appelerGmailConnexion(action, extra = {}) {
  const { data, error } = await invoquerFonction("gmail-connexion", { action, ...extra });
  if (error) {
    let detail = error.message;
    try {
      if (error.context?.status === 404) detail = "La fonction « gmail-connexion » n'est pas encore déployée dans Supabase.";
      else if (error.context && typeof error.context.json === "function") {
        const body = await error.context.json();
        if (body?.error) detail = body.error;
      }
    } catch (_e) {
      // Corps illisible : message générique.
    }
    throw new Error(detail || "Erreur de connexion à la fonction Gmail.");
  }
  if (!data?.ok) throw new Error(data?.error || "Réponse inattendue de la fonction Gmail.");
  return data;
}

function GmailSection() {
  const [etat, setEtat] = useState(null); // null = chargement
  const [enCours, setEnCours] = useState(false);
  const [message, setMessage] = useState(null);

  const charger = () => {
    appelerGmailConnexion("etat")
      .then((d) => setEtat(d))
      .catch((e) => { setEtat({ connecte: false }); setMessage({ type: "erreur", texte: String(e.message || e) }); });
  };
  useEffect(charger, []);

  const connecter = async () => {
    setEnCours(true);
    setMessage(null);
    try {
      const { url } = await appelerGmailConnexion("lien", { retour: window.location.origin });
      window.location.href = url;
    } catch (e) {
      setMessage({ type: "erreur", texte: String(e.message || e) });
      setEnCours(false);
    }
  };

  const deconnecter = async () => {
    setEnCours(true);
    setMessage(null);
    try {
      await appelerGmailConnexion("deconnecter");
      setEtat({ connecte: false });
      setMessage({ type: "ok", texte: "Gmail est déconnecté : l'assistant n'a plus accès à la boîte." });
    } catch (e) {
      setMessage({ type: "erreur", texte: String(e.message || e) });
    }
    setEnCours(false);
  };

  return (
    <section className="card">
      <h3>Gmail</h3>
      <p className="hint">
        Reliez la boîte Gmail de l'entreprise à l'assistant : il pourra faire le point sur les mails, lire les devis
        fournisseurs en pièce jointe et préparer des e-mails, toujours envoyés après votre validation. Une seule connexion
        suffit pour tous les appareils : faites-la de préférence depuis l'ordinateur.
      </p>

      {message && (
        <div className={"entretien-annuel-badge " + (message.type === "ok" ? "ok" : "late")}>
          <Icon name={message.type === "ok" ? "check" : "alert"} size={14} /> {message.texte}
        </div>
      )}

      <div className="notif-actions">
        {etat === null ? (
          <span className="hint">Vérification…</span>
        ) : etat.connecte ? (
          <>
            <span className="pill pill-ok"><Icon name="check" size={13} /> Connecté{etat.email ? ` : ${etat.email}` : ""}</span>
            <DeleteButton label="Déconnecter" onConfirm={deconnecter} />
          </>
        ) : (
          <button className="btn-primary" onClick={connecter} disabled={enCours}>
            <Icon name="mail" size={16} /> {enCours ? "Ouverture de Google…" : "Connecter Gmail"}
          </button>
        )}
      </div>
    </section>
  );
}

/* ---------- Fournisseurs ----------
   Utilisés par l'assistant pour les demandes de prix : à qui écrire, et
   quelles marques chaque fournisseur distribue. */
function FournisseurForm({ initial, onCancel, onSubmit }) {
  const [nom, setNom] = useState(initial?.nom || "");
  const [contact, setContact] = useState(initial?.contact || "");
  const [email, setEmail] = useState(initial?.email || "");
  const [tel, setTel] = useState(initial?.tel || "");
  const [marques, setMarques] = useState(initial?.marques || "");
  const [notes, setNotes] = useState(initial?.notes || "");

  const emailValide = !email.trim() || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

  const enregistrer = () => {
    if (!nom.trim() || !emailValide) return;
    onSubmit({
      id: initial?.id || "fo" + Date.now(),
      nom: nom.trim(),
      contact: contact.trim(),
      email: email.trim(),
      tel,
      marques: marques.trim(),
      notes: notes.trim(),
    });
  };

  return (
    <div className="card form-card">
      <div className="form-grid">
        <label>Nom du fournisseur<input value={nom} onChange={(e) => setNom(e.target.value)} placeholder="Ex : Clim Distribution Perpignan" /></label>
        <label>Contact<input value={contact} onChange={(e) => setContact(e.target.value)} placeholder="Ex : Julien, comptoir" /></label>
        <label>E-mail pour les devis
          <input type="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="devis@fournisseur.fr" />
          {!emailValide && <span className="hint alerte"><Icon name="alert" size={13} /> Adresse e-mail invalide</span>}
        </label>
        <label>Téléphone
          <input value={tel} onChange={(e) => setTel(formaterTelephone(e.target.value))} inputMode="tel" placeholder="04 00 00 00 00" />
        </label>
        <label className="grid-full">Marques et produits
          <input value={marques} onChange={(e) => setMarques(e.target.value)} placeholder="Ex : Daikin, Mitsubishi, pièces détachées, fluides" />
          <span className="hint">L'assistant s'en sert pour choisir à qui demander un prix.</span>
        </label>
        <label className="grid-full">Notes
          <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Ex : compte client n° 1234, livraison le lendemain avant 10h" />
        </label>
      </div>
      <div className="form-actions">
        <button className="btn-ghost" onClick={onCancel}>Annuler</button>
        <button className="btn-primary" onClick={enregistrer} disabled={!nom.trim() || !emailValide}>
          {initial ? "Enregistrer les modifications" : "Ajouter le fournisseur"}
        </button>
      </div>
    </div>
  );
}

function Fournisseurs({ fournisseurs, erreur, onSave, onDelete }) {
  const [edition, setEdition] = useState(null); // null, "nouveau" ou le fournisseur modifié
  const [recherche, setRecherche] = useState("");

  const sansAccent = (t) => String(t || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  const mots = sansAccent(recherche).split(/\s+/).filter(Boolean);
  const affiches = [...fournisseurs]
    .sort((a, b) => String(a.nom || "").localeCompare(String(b.nom || ""), "fr"))
    .filter((f) => {
      const botte = sansAccent([f.nom, f.contact, f.email, f.tel, f.marques, f.notes].join(" "));
      return mots.every((m) => botte.includes(m));
    });

  return (
    <div>
      <header className="page-head row-between">
        <div>
          <h1>Fournisseurs</h1>
          <p>Vos fournisseurs habituels : l'assistant s'en sert pour les demandes de prix</p>
        </div>
        <button className="btn-primary" onClick={() => setEdition(edition === "nouveau" ? null : "nouveau")}>
          <Icon name="plus" size={16} /> Nouveau fournisseur
        </button>
      </header>

      {erreur && (
        <div className="card">
          <p className="hint alerte"><Icon name="alert" size={13} /> La liste des fournisseurs n'est pas encore disponible : le script SQL de création de la table « fournisseurs » doit être lancé dans Supabase.</p>
        </div>
      )}

      {edition && (
        <FournisseurForm
          key={edition === "nouveau" ? "nouveau" : edition.id}
          initial={edition === "nouveau" ? null : edition}
          onCancel={() => setEdition(null)}
          onSubmit={(f) => { onSave(f); setEdition(null); }}
        />
      )}

      <section className="card">
        {fournisseurs.length > 3 && (
          <div className="recherche-client">
            <input value={recherche} onChange={(e) => setRecherche(e.target.value)} placeholder="Rechercher : nom, marque, produit..." />
            {recherche && (
              <button type="button" className="icon-btn" onClick={() => setRecherche("")} title="Effacer la recherche">
                <Icon name="close" size={15} />
              </button>
            )}
          </div>
        )}
        <ul className="list">
          {fournisseurs.length === 0 && <li className="empty">Aucun fournisseur pour l'instant. Ajoutez ceux à qui vous demandez des prix.</li>}
          {fournisseurs.length > 0 && affiches.length === 0 && <li className="empty">Aucun fournisseur ne correspond à cette recherche.</li>}
          {affiches.map((f) => (
            <li key={f.id} className="row">
              <div className="fournisseur-infos">
                <div className="row-title">{f.nom}{f.contact ? <span className="fournisseur-contact"> · {f.contact}</span> : null}</div>
                {f.marques && <div className="row-sub">{f.marques}</div>}
                <div className="fournisseur-liens">
                  {f.email && <a className="telephone-lien" href={`mailto:${f.email}`}><Icon name="mail" size={13} /><span>{f.email}</span></a>}
                  <TelephoneLien numero={f.tel} />
                </div>
                {f.notes && <div className="row-sub fournisseur-notes">{f.notes}</div>}
              </div>
              <div className="fournisseur-actions">
                <button className="icon-btn" onClick={() => setEdition(f)} title="Modifier ce fournisseur"><Icon name="edit" size={15} /></button>
                <DeleteButton onConfirm={() => onDelete(f.id)} />
              </div>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

/* ---------- OneDrive : rangement automatique des documents ----------
   Chaque rapport validé est converti en PDF dans l'application, puis envoyé
   par la fonction Supabase « onedrive-connexion » dans le dossier du client :
   CLIENTS/<NOM Prénom>/RAPPORTS/<NOM JJ.MM.AA TYPE>.pdf (pour un client pro, le
   dossier porte le nom de la société : il est donné en premier). Les contrats ajoutés
   à une fiche client vont dans CLIENTS/<NOM Prénom>/CONTRAT/.
   N'importe quel appareil ouvert (téléphone ou ordinateur) s'en charge : un
   rapport fait hors connexion part dès que le réseau revient. */
async function appelerOneDrive(action, extra = {}) {
  const { data, error } = await invoquerFonction("onedrive-connexion", { action, ...extra });
  if (error) {
    let detail = error.message;
    try {
      if (error.context?.status === 404) detail = "La fonction « onedrive-connexion » n'est pas encore déployée dans Supabase.";
      else if (error.context && typeof error.context.json === "function") {
        const body = await error.context.json();
        if (body?.error) detail = body.error;
      }
    } catch (_e) {
      // Corps illisible : message générique.
    }
    throw new Error(detail || "Erreur de connexion à la fonction OneDrive.");
  }
  if (!data?.ok) throw new Error(data?.error || "Réponse inattendue de la fonction OneDrive.");
  return data;
}

// Empreinte d'un document : sert à savoir s'il a changé depuis son envoi.
function empreinte(valeur) {
  const texte = JSON.stringify(valeur);
  let h = 2166136261;
  for (let i = 0; i < texte.length; i++) {
    h ^= texte.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36) + "-" + texte.length.toString(36);
}

function empreinteRapport(r) {
  const { onedrive, ...reste } = r; // eslint-disable-line no-unused-vars
  return empreinte(reste);
}

/* ---------- Contrats d'un client ----------
   Un client peut avoir plusieurs contrats (client.contrats). Les fiches d'avant
   n'en avaient qu'un (client.contrat + client.onedriveContrat) : il est repris
   ici comme premier contrat, sans rien changer à la fiche tant qu'elle n'est
   pas modifiée. */
function contratsDe(client) {
  if (Array.isArray(client?.contrats)) return client.contrats;
  if (!client?.contrat) return [];
  return [{ id: "k0", rang: 1, ...client.contrat, ...(client.onedriveContrat ? { onedrive: client.onedriveContrat } : {}) }];
}
const aUnContrat = (client) => contratsDe(client).length > 0;
// Fiche enregistrée avec la liste des contrats (l'ancien champ unique disparaît).
function ficheAvecContrats(client, contrats) {
  const { contrat: _ancien, onedriveContrat: _ancienOd, ...reste } = client;
  return { ...reste, contrats };
}
const LIBELLE_TYPE_CONTRAT = { air_air: "PAC air/air", air_eau: "PAC air/eau" };
function libelleContrat(k) {
  const type = LIBELLE_TYPE_CONTRAT[k?.details?.typeContrat] || "";
  return [k?.nom || "Contrat", type && !String(k?.nom || "").toLowerCase().includes(type.toLowerCase()) ? type : "", k?.dateAjout ? "du " + k.dateAjout : ""].filter(Boolean).join(" · ");
}

function empreinteContrat(contrat) {
  return empreinte([contrat?.nom, contrat?.dateAjout, contrat?.ajouteLe, String(contrat?.data || "").length, String(contrat?.data || "").slice(-64)]);
}

// « 03/10/2026 » ou « 2026-10-03 » → « 03.10.26 », comme dans tes fichiers.
function datePourFichier(date) {
  const t = String(date || "");
  let m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return `${m[1].padStart(2, "0")}.${m[2].padStart(2, "0")}.${m[3].slice(2)}`;
  m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[3]}.${m[2]}.${m[1].slice(2)}`;
  const d = new Date();
  return `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.${String(d.getFullYear()).slice(2)}`;
}

const TYPE_POUR_FICHIER = { mise_en_service: "MISE EN SERVICE", entretien: "ENTRETIEN", diagnostic: "DEPANNAGE" };

// Variante du rapport imprimable, mise en page pour un PDF A4 : les règles
// générales (corps de page, titres) sont limitées au rapport, pour ne pas
// déteindre sur l'application pendant la conversion.
function htmlRapportPourPdf(html) {
  const style = (html.match(/<style>([\s\S]*?)<\/style>/) || [])[1] || "";
  const corps = (html.match(/<div class="pdf-page">([\s\S]*)<\/div>\s*<\/body>/) || [])[1] || "";
  const styleCible = style
    .replace(/@import[^;]+;/g, "")
    .replace(/@media print\s*\{[\s\S]*?\}\s*\}/, "")
    .replace(/(^|\})\s*\*\s*\{/g, "$1 .pdf-rendu * {")
    .replace(/(^|\})\s*body\s*\{/g, "$1 .pdf-rendu {")
    .replace(/(^|\})\s*h1\s*\{/g, "$1 .pdf-rendu h1 {")
    .replace(/(^|\})\s*p\s*\{/g, "$1 .pdf-rendu p {");
  return `<style>${styleCible}
    .pdf-rendu { background: #fff; width: 700px; }
    .pdf-rendu .pdf-page { box-shadow: none; margin: 0; max-width: none; padding: 0; border-radius: 0; }
    /* Photos : jamais coupées, deux par page naturellement ; pas de saut de
       page forcé (mal compté par la conversion, il isolait des photos et
       laissait une page blanche à la fin). */
    .pdf-rendu .pdf-photo-item, .pdf-rendu .pdf-photo-item:nth-child(2n) { page-break-after: auto; break-after: auto; margin-bottom: 20px; }
  </style><div class="pdf-page">${corps}</div>`;
}

const ESTIME_TELEPHONE = typeof navigator !== "undefined" && /iPhone|iPad|iPod|Android/i.test(navigator.userAgent || "");

async function genererPdfBase64(html) {
  const { default: html2pdf } = await import("html2pdf.js");
  // L'enveloppe est placée hors de l'écran pour que la conversion ne se voie
  // pas ; seul son contenu est converti (le décalage n'est pas recopié).
  const enveloppe = document.createElement("div");
  enveloppe.style.cssText = "position:fixed;left:-10000px;top:0;width:700px;";
  const conteneur = document.createElement("div");
  conteneur.className = "pdf-rendu";
  conteneur.innerHTML = htmlRapportPourPdf(html);
  enveloppe.appendChild(conteneur);
  document.body.appendChild(enveloppe);
  try {
    await Promise.all([...conteneur.querySelectorAll("img")].map((img) => (img.complete ? null : new Promise((ok) => { img.onload = ok; img.onerror = ok; }))));
    if (document.fonts?.ready) await document.fonts.ready;
    // Finesse du PDF : le rapport est « photographié » puis mis en pages.
    // Avant, la photo était prise en basse définition (×1,15 sur iPad et
    // téléphone, ×1,6 sur ordinateur) et compressée : texte flou. On vise
    // maintenant ×3 (environ 290 points par pouce), en restant sous la taille
    // d'image maximale qu'accepte Safari sur iPad/iPhone (16 millions de
    // points), sinon la page sortirait blanche sur un très long rapport.
    const largeur = conteneur.scrollWidth || 700;
    const hauteur = conteneur.scrollHeight || 1000;
    const maxPoints = ESTIME_TELEPHONE ? 16e6 : 120e6;
    const echelle = Math.max(1, Math.min(3, Math.sqrt(maxPoints / (largeur * hauteur)) * 0.98));
    const uri = await html2pdf()
      .set({
        margin: [12, 12, 14, 12],
        image: { type: "jpeg", quality: 0.95 },
        html2canvas: { scale: echelle, useCORS: true, backgroundColor: "#ffffff", logging: false },
        jsPDF: { unit: "mm", format: "a4", orientation: "portrait" },
        pagebreak: { mode: ["css", "legacy"], avoid: [".pdf-bloc-insecable", ".pdf-checklist li", ".pdf-table tr", ".pdf-photo-item", ".pdf-signatures", "img[data-photo]"] },
      })
      .from(conteneur)
      .outputPdf("datauristring");
    return String(uri).split(",")[1];
  } finally {
    enveloppe.remove();
  }
}

// Identifiant de cet appareil, pour qu'un téléphone et l'ordinateur ouverts
// en même temps n'envoient pas deux fois le même document.
const ID_APPAREIL = "ap" + Math.random().toString(36).slice(2, 10);

function useRangementOneDrive({ reports, clients, settings, upsertReport, upsertClient }) {
  const [etat, setEtat] = useState(null);
  const enCours = useRef(false);
  const echecs = useRef({}); // id → { nb, prochain }

  // Nouvel essai régulier des envois qui ont échoué (réseau, OneDrive occupé…).
  const [tic, setTic] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTic((x) => x + 1), 2 * 60000);
    return () => clearInterval(t);
  }, []);

  const rafraichir = () => appelerOneDrive("etat").then(setEtat).catch(() => setEtat(null));
  useEffect(() => { rafraichir(); }, []);

  useEffect(() => {
    if (!etat?.connecte || !etat?.dossier) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    if (enCours.current) return;
    const depuis = Date.parse(etat.depuis || "") || Date.now();
    const maintenant = Date.now();
    const disponible = (cle) => {
      const e = echecs.current[cle];
      return !e || (e.nb < 5 && e.prochain <= maintenant);
    };
    const reserveAilleurs = (o) => o?.parAppareil && o.parAppareil !== ID_APPAREIL && maintenant - (o.reserveLe || 0) < 3 * 60000;

    const aEviter = lireStockage(CLE_PDF_A_EVITER, []);
    const rapports = reports.filter((r) => {
      if (!r.valide || !r.client) return false;
      if (aEviter.includes(r.id)) return false; // a déjà fait fermer l'appli ici
      const cree = Number(String(r.id || "").slice(1));
      const nouveau = Number.isFinite(cree) && cree >= depuis;
      if (!nouveau && !r.onedrive?.itemId) return false; // anciens rapports : non renvoyés
      if (r.onedrive?.signature === empreinteRapport(r)) return false;
      return !reserveAilleurs(r.onedrive) && disponible(r.id);
    });
    const contrats = [];
    clients.forEach((c) => contratsDe(c).forEach((k) => {
      if (k.data && (k.ajouteLe || 0) >= depuis &&
        k.onedrive?.signature !== empreinteContrat(k) &&
        !reserveAilleurs(k.onedrive) && disponible("contrat-" + c.id + "-" + k.id)) contrats.push({ c, k });
    }));
    if (rapports.length === 0 && contrats.length === 0) return;

    enCours.current = true;
    (async () => {
      for (const r of rapports) {
        const signature = empreinteRapport(r);
        upsertReport({ ...r, onedrive: { ...(r.onedrive || {}), parAppareil: ID_APPAREIL, reserveLe: Date.now() } });
        try {
          const fiche = clients.find((c) => c.nom === r.client);
          ecrireStockage(CLE_PDF_EN_COURS, { id: r.id, client: r.client, debut: Date.now() });
          let contenu;
          try {
            contenu = await genererPdfBase64(await htmlRapportAvecPhotos(r, settings, clients));
          } finally {
            ecrireStockage(CLE_PDF_EN_COURS, null);
          }
          const res = await appelerOneDrive("ranger", {
            client: [...new Set([fiche ? libelleClient(fiche) : "", r.client, fiche?.raisonSociale].filter(Boolean))],
            sous_dossier: "RAPPORTS",
            nom_fichier: `{NOM} ${datePourFichier(r.date)} ${TYPE_POUR_FICHIER[r.type] || "RAPPORT"}.pdf`,
            contenu,
            item_id: r.onedrive?.itemId || undefined,
          });
          upsertReport({ ...r, onedrive: { itemId: res.item_id, chemin: res.chemin, nom: res.nom, signature, envoyeLe: new Date().toISOString() } });
          delete echecs.current[r.id];
        } catch (e) {
          const nb = (echecs.current[r.id]?.nb || 0) + 1;
          echecs.current[r.id] = { nb, prochain: Date.now() + nb * 2 * 60000 };
          upsertReport({ ...r, onedrive: { ...(r.onedrive || {}), parAppareil: null, erreur: String(e?.message || e) } });
        }
      }
      // Fiches à jour au fil des envois (un client peut avoir plusieurs contrats).
      const fiches = {};
      const majContrat = (c, kid, onedrive) => {
        const fiche = fiches[c.id] || c;
        const suivante = ficheAvecContrats(fiche, contratsDe(fiche).map((x) => (x.id === kid ? { ...x, onedrive } : x)));
        fiches[c.id] = suivante;
        upsertClient(suivante);
      };
      for (const { c, k } of contrats) {
        const cle = "contrat-" + c.id + "-" + k.id;
        const signature = empreinteContrat(k);
        majContrat(c, k.id, { ...(k.onedrive || {}), parAppareil: ID_APPAREIL, reserveLe: Date.now() });
        try {
          const extension = (String(k.nom || "").match(/\.([a-z0-9]{2,5})$/i) || [, "pdf"])[1].toLowerCase();
          const rang = Number(k.rang) || 1;
          const res = await appelerOneDrive("ranger", {
            client: [...new Set([libelleClient(c), c.nom, c.raisonSociale].filter(Boolean))],
            sous_dossier: "CONTRAT",
            // Même nom que le contrat généré : « Contrat maintenance - AGULLO Maxime.pdf »,
            // puis « … (2).pdf » pour le deuxième contrat du client, etc.
            nom_fichier: `Contrat maintenance - ${String(c.raisonSociale || c.nom || "client").replace(/[\\/:*?"<>|]/g, "-").trim()}${rang > 1 ? ` (${rang})` : ""}.${extension}`,
            contenu: k.data,
            item_id: k.onedrive?.itemId || undefined,
          });
          majContrat(c, k.id, { itemId: res.item_id, chemin: res.chemin, signature, envoyeLe: new Date().toISOString() });
          delete echecs.current[cle];
        } catch (e) {
          const nb = (echecs.current[cle]?.nb || 0) + 1;
          echecs.current[cle] = { nb, prochain: Date.now() + nb * 2 * 60000 };
          majContrat(c, k.id, { ...(k.onedrive || {}), parAppareil: null, erreur: String(e?.message || e) });
        }
      }
      enCours.current = false;
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reports, clients, etat, tic]);

  // Nouvel essai au retour du réseau.
  useEffect(() => {
    const relancer = () => { echecs.current = {}; rafraichir(); };
    window.addEventListener("online", relancer);
    return () => window.removeEventListener("online", relancer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { etat, rafraichir };
}

function OneDriveSection({ etat, onChange }) {
  const [enCours, setEnCours] = useState(false);
  const [message, setMessage] = useState(null);
  const [chemin, setChemin] = useState("");

  const executer = async (fn) => {
    setEnCours(true);
    setMessage(null);
    try { await fn(); } catch (e) { setMessage({ type: "erreur", texte: String(e.message || e) }); }
    setEnCours(false);
  };

  const connecter = () => executer(async () => {
    const { url } = await appelerOneDrive("lien", { retour: window.location.origin });
    window.location.href = url;
  });

  const deconnecter = () => executer(async () => {
    await appelerOneDrive("deconnecter");
    setMessage({ type: "ok", texte: "OneDrive est déconnecté : plus aucun document n'y sera rangé." });
    onChange();
  });

  const choisirDossier = () => executer(async () => {
    const res = await appelerOneDrive("dossier", { chemin });
    setMessage({ type: "ok", texte: `Dossier des clients trouvé : ${res.dossier}` });
    onChange();
  });

  return (
    <section className="card">
      <h3>OneDrive</h3>
      <p className="hint">
        Chaque rapport validé est enregistré en PDF dans le dossier OneDrive du client (RAPPORTS), et chaque contrat ajouté
        à une fiche client dans son dossier CONTRAT. Le classement se fait tout seul, depuis le téléphone comme depuis
        l'ordinateur, même s'il est éteint. Les rapports antérieurs à la connexion ne sont pas renvoyés.
      </p>

      {message && (
        <div className={"entretien-annuel-badge " + (message.type === "ok" ? "ok" : "late")}>
          <Icon name={message.type === "ok" ? "check" : "alert"} size={14} /> {message.texte}
        </div>
      )}

      {etat?.connecte ? (
        <>
          <div className="notif-actions">
            <span className="pill pill-ok"><Icon name="check" size={13} /> Connecté{etat.email ? ` : ${etat.email}` : ""}</span>
            <DeleteButton label="Déconnecter" onConfirm={deconnecter} />
          </div>
          {etat.dossier ? (
            <p className="hint onedrive-dossier"><Icon name="check" size={13} /> Dossier des clients : <strong>{etat.dossier}</strong></p>
          ) : (
            <div className="onedrive-chemin">
              <p className="hint alerte"><Icon name="alert" size={13} /> Dossier des clients introuvable automatiquement. Indiquez son emplacement dans OneDrive :</p>
              <div className="onedrive-chemin-ligne">
                <input value={chemin} onChange={(e) => setChemin(e.target.value)} placeholder="Ex : Bureau/RCLIM PYRENEES/CLIENTS" />
                <button className="btn-primary" onClick={choisirDossier} disabled={enCours || !chemin.trim()}>Vérifier</button>
              </div>
            </div>
          )}
        </>
      ) : (
        <div className="notif-actions">
          <button className="btn-primary" onClick={connecter} disabled={enCours || etat === undefined}>
            <Icon name="folder" size={16} /> {enCours ? "Ouverture de Microsoft…" : "Connecter OneDrive"}
          </button>
        </div>
      )}
    </section>
  );
}

/* ---------- Règles de classement ----------
   Chaque règle dit où l'assistant range un type de document reçu par
   e-mail : le dossier est choisi dans un explorateur du OneDrive, puis on
   indique les sous-dossiers à créer et la façon de nommer le fichier. Le
   texte lu par l'assistant (settings.reglesClassement) est produit à partir
   de cette liste à l'enregistrement. */

const SOUS_DOSSIERS_REGLE = [
  { id: "aucun", libelle: "Directement dans ce dossier" },
  { id: "annee", libelle: "Un sous-dossier par année (2026)" },
  { id: "annee_mois", libelle: "Par année puis par mois (2026 / AOUT 2026)" },
  { id: "client", libelle: "Dans le dossier du client (DEVIS, FACTURES…)" },
];

const NOMMAGES_REGLE = [
  { id: "fournisseur_mois", libelle: "FOURNISSEUR MM.AA (ex. WURTH 08.26)" },
  { id: "nom_date_type", libelle: "NOM JJ.MM.AA TYPE (ex. BERNADET 03.10.26 DEVIS)" },
  { id: "origine", libelle: "Garder le nom d'origine" },
  { id: "libre", libelle: "Autre (à préciser)" },
];

const REGLES_CLASSEMENT_DEFAUT_LISTE = [
  { id: "rg1", quoi: "Factures fournisseurs", dossier: "Bureau/RCLIM PYRENEES/FOURNISSEURS/1-FACTURES FOURNISSEURS", sousDossiers: "annee_mois", nommage: "fournisseur_mois", nommageLibre: "" },
  { id: "rg2", quoi: "Documents d'un client (devis signé, bon de commande, photos, plans…)", dossier: "Bureau/RCLIM PYRENEES/CLIENTS", sousDossiers: "client", nommage: "nom_date_type", nommageLibre: "" },
];

// Même mise en forme que dans la fonction assistant (texte lu par l'IA).
function texteReglesClassement(liste) {
  return (liste || [])
    .filter((r) => r.quoi && r.quoi.trim() && r.dossier && r.dossier.trim())
    .map((r) => {
      const sous = {
        aucun: "",
        annee: "/[ANNÉE]",
        annee_mois: "/[ANNÉE]/[MOIS ANNÉE en majuscules sans accent, ex. AOUT 2026] — mois et année du document, pas de la réception",
        client: "/[dossier du client]/[DEVIS, FACTURES, RAPPORTS, CONTRAT ou PHOTOS selon le document]",
      }[r.sousDossiers || "aucun"] || "";
      const nom = {
        fournisseur_mois: "[FOURNISSEUR en majuscules] [MM.AA], ex. WURTH 08.26 (s'il en existe déjà, le numéro est ajouté automatiquement : PARTEDIS 2 08.26)",
        nom_date_type: "[NOM] [JJ.MM.AA] [TYPE], ex. BERNADET 03.10.26 DEVIS SIGNE",
        origine: "garder le nom d'origine du fichier",
        libre: r.nommageLibre || "garder le nom d'origine du fichier",
      }[r.nommage || "origine"];
      return `${r.quoi.trim()} → ${r.dossier.trim()}${sous}. Nom du fichier : ${nom}.`;
    })
    .join("\n");
}

function ExplorateurOneDrive({ depart, onChoisir, onFermer }) {
  const [chemin, setChemin] = useState(depart || "");
  const [contenu, setContenu] = useState(null);
  const [erreur, setErreur] = useState("");

  useEffect(() => {
    let actif = true;
    setContenu(null);
    setErreur("");
    appelerOneDrive("parcourir", { chemin })
      .then((res) => {
        if (!actif) return;
        if (!res.existe) {
          // Dossier disparu (renommé, supprimé) : on remonte d'un cran.
          if (chemin) setChemin(chemin.split("/").slice(0, -1).join("/"));
          else setContenu([]);
          return;
        }
        setContenu((res.contenu || []).filter((x) => x.type === "dossier"));
      })
      .catch((e) => { if (actif) setErreur(String(e.message || e)); });
    return () => { actif = false; };
  }, [chemin]);

  const segments = chemin ? chemin.split("/") : [];

  return (
    <div className="pdf-modal-overlay" onClick={onFermer}>
      <div className="pdf-modal-box explorateur" onClick={(e) => e.stopPropagation()}>
        <div className="pdf-modal-toolbar">
          <span className="pdf-modal-title"><Icon name="folder" size={16} /> Choisir un dossier OneDrive</span>
          <button className="icon-btn" onClick={onFermer} aria-label="Fermer"><Icon name="close" size={18} /></button>
        </div>

        <div className="explorateur-chemin" role="navigation" aria-label="Emplacement">
          <button className="explorateur-segment" onClick={() => setChemin("")}>OneDrive</button>
          {segments.map((seg, i) => (
            <React.Fragment key={i}>
              <Icon name="chevronRight" size={14} />
              <button className="explorateur-segment" onClick={() => setChemin(segments.slice(0, i + 1).join("/"))}>{seg}</button>
            </React.Fragment>
          ))}
        </div>

        <div className="explorateur-liste">
          {erreur && <p className="hint alerte"><Icon name="alert" size={13} /> {erreur}</p>}
          {!erreur && contenu === null && <p className="hint">Chargement…</p>}
          {contenu && contenu.length === 0 && <p className="hint">Aucun sous-dossier ici.</p>}
          {contenu && contenu.map((d) => (
            <button key={d.id} className="explorateur-dossier" onClick={() => setChemin(chemin ? `${chemin}/${d.nom}` : d.nom)}>
              <Icon name="folder" size={18} />
              <span>{d.nom}</span>
              <Icon name="chevronRight" size={16} />
            </button>
          ))}
        </div>

        <div className="explorateur-pied">
          <span className="explorateur-choix">{chemin || "Racine du OneDrive"}</span>
          <div className="explorateur-boutons">
            <button className="btn-ghost" onClick={onFermer}>Annuler</button>
            <button className="btn-primary" onClick={() => onChoisir(chemin)} disabled={!chemin}>Choisir ce dossier</button>
          </div>
        </div>
      </div>
    </div>
  );
}

function ReglesClassement({ liste, onChange, oneDriveConnecte }) {
  const [explorateurPour, setExplorateurPour] = useState(null); // id de la règle

  const modifier = (id, patch) => onChange(liste.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const ajouter = () => onChange([...liste, { id: "rg" + Date.now(), quoi: "", dossier: "", sousDossiers: "aucun", nommage: "origine", nommageLibre: "" }]);
  const supprimer = (id) => onChange(liste.filter((r) => r.id !== id));
  const regleOuverte = liste.find((r) => r.id === explorateurPour);

  return (
    <section className="card">
      <h3>Règles de classement</h3>
      <p className="hint">
        Où l'assistant range les fichiers reçus par e-mail. Pour chaque type de document, choisissez le dossier dans votre
        OneDrive. Quand aucune règle ne convient, l'assistant vous demande ; vous pouvez aussi lui dire « à l'avenir,
        range les factures X dans… » et il proposera d'ajouter la règle.
      </p>
      {!oneDriveConnecte && <p className="hint alerte"><Icon name="alert" size={13} /> Connectez d'abord OneDrive (section au-dessus) pour pouvoir choisir les dossiers.</p>}

      <div className="regles-liste">
        {liste.map((r) => (
          <div key={r.id} className="regle">
            <label>Type de document
              <input value={r.quoi} onChange={(e) => modifier(r.id, { quoi: e.target.value })} placeholder="Ex : Notices et documentations techniques" />
            </label>
            <div className="field-col">
              Dossier
              <button type="button" className={"regle-dossier" + (r.dossier ? "" : " vide")} onClick={() => setExplorateurPour(r.id)} disabled={!oneDriveConnecte}>
                <Icon name="folder" size={16} />
                <span>{r.dossier || "Choisir le dossier…"}</span>
              </button>
            </div>
            <div className="regle-options">
              <label>Rangement dans le dossier
                <select value={r.sousDossiers} onChange={(e) => modifier(r.id, { sousDossiers: e.target.value })}>
                  {SOUS_DOSSIERS_REGLE.map((o) => <option key={o.id} value={o.id}>{o.libelle}</option>)}
                </select>
              </label>
              <label>Nom du fichier
                <select value={r.nommage} onChange={(e) => modifier(r.id, { nommage: e.target.value })}>
                  {NOMMAGES_REGLE.map((o) => <option key={o.id} value={o.id}>{o.libelle}</option>)}
                </select>
              </label>
            </div>
            {r.nommage === "libre" && (
              <label>Nom à donner
                <input value={r.nommageLibre} onChange={(e) => modifier(r.id, { nommageLibre: e.target.value })} placeholder="Ex : MARQUE MODELE NOTICE" />
              </label>
            )}
            <div className="regle-actions">
              <DeleteButton label="Supprimer la règle" onConfirm={() => supprimer(r.id)} />
            </div>
          </div>
        ))}
      </div>

      <button type="button" className="btn-ghost" onClick={ajouter}><Icon name="plus" size={15} /> Ajouter une règle</button>
      <p className="hint">Pensez à cliquer sur le bouton d'enregistrement en bas de la page.</p>

      {regleOuverte && (
        <ExplorateurOneDrive
          depart={regleOuverte.dossier || "Bureau/RCLIM PYRENEES"}
          onFermer={() => setExplorateurPour(null)}
          onChoisir={(chemin) => { modifier(regleOuverte.id, { dossier: chemin }); setExplorateurPour(null); }}
        />
      )}
    </section>
  );
}

/* ---------- Paramètres ---------- */
function Parametres({ settings, setSettings, theme, setTheme, accent, setAccent, oneDrive, onRevoirAccueil, nbFichesPennylane, majFichesPennylane, onMajFichesPennylane }) {
  const [draft, setDraft] = useState(settings);
  const [saved, setSaved] = useState(false);
  // Une règle ajoutée depuis l'assistant apparaît ici tout de suite, tant
  // que le champ n'est pas en cours de modification.
  const reglesModifiees = useRef(false);
  useEffect(() => {
    if (!reglesModifiees.current) setDraft((d) => ({ ...d, reglesClassementListe: settings.reglesClassementListe, reglesClassement: settings.reglesClassement }));
  }, [settings.reglesClassementListe, settings.reglesClassement]);
  // La mémoire de l'assistant se modifie hors de ce formulaire : on la garde
  // à jour ici, pour qu'un « Enregistrer » ne l'efface pas.
  useEffect(() => {
    setDraft((d) => ({ ...d, memoireAssistant: settings.memoireAssistant }));
  }, [settings.memoireAssistant]);

  // Rubrique ouverte (une seule à la fois) et modèle en cours de modification.
  const [rubrique, setRubrique] = useState(null);
  const [modeleOuvert, setModeleOuvert] = useState(null);
  const basculer = (id) => { setRubrique((r) => (r === id ? null : id)); setModeleOuvert(null); };

  const updateTechnicien = (patch) => { setDraft((s) => ({ ...s, technicien: { ...s.technicien, ...patch } })); setSaved(false); };
  const updateEntreprise = (patch) => { setDraft((s) => ({ ...s, entreprise: { ...s.entreprise, ...patch } })); setSaved(false); };
  const updatePennylane = (patch) => { setDraft((s) => ({ ...s, pennylane: { ...(s.pennylane || {}), ...patch } })); setSaved(false); };

  const addTableau = () => {
    const id = "tpl" + Date.now();
    setDraft((s) => ({ ...s, tableaux: [...(s.tableaux || []), { id, nom: "", rows: [["", ""], ["", ""]] }] }));
    setModeleOuvert(id);
    setSaved(false);
  };
  const updateTableau = (id, next) => {
    setDraft((s) => ({ ...s, tableaux: s.tableaux.map((t) => (t.id === id ? next : t)) }));
    setSaved(false);
  };
  const removeTableau = (id) => {
    setDraft((s) => ({ ...s, tableaux: s.tableaux.filter((t) => t.id !== id) }));
    setSaved(false);
  };

  const addChecklistTpl = () => {
    const id = "cktpl" + Date.now();
    setDraft((s) => ({ ...s, checklists: [...(s.checklists || []), { id, nom: "", type: "entretien", items: [{ label: "" }] }] }));
    setModeleOuvert(id);
    setSaved(false);
  };
  const updateChecklistTpl = (id, next) => {
    setDraft((s) => ({ ...s, checklists: s.checklists.map((t) => (t.id === id ? next : t)) }));
    setSaved(false);
  };
  const removeChecklistTpl = (id) => {
    setDraft((s) => ({ ...s, checklists: s.checklists.filter((t) => t.id !== id) }));
    setSaved(false);
  };

  const handleSave = () => {
    // Le texte lu par l'assistant est reconstruit à partir des règles.
    const liste = draft.reglesClassementListe || REGLES_CLASSEMENT_DEFAUT_LISTE;
    setSettings({ ...draft, reglesClassementListe: liste, reglesClassement: texteReglesClassement(liste) });
    setSaved(true);
    reglesModifiees.current = false;
  };

  const n = (nb, mot) => `${nb} ${mot}${nb > 1 ? "s" : ""}`;
  const listeRegles = draft.reglesClassementListe || REGLES_CLASSEMENT_DEFAUT_LISTE;
  const TYPES_RAPPORT = { mise_en_service: "Mise en service", entretien: "Entretien", diagnostic: "Diagnostic / dépannage" };

  return (
    <div>
      <header className="page-head">
        <h1>Paramètres</h1>
        <p>Informations générales utilisées automatiquement dans vos rapports</p>
      </header>

      <div className="grid-2">
        <section className="card">
          <h3>Technicien</h3>
          <label>Nom du technicien
            <input
              value={draft.technicien.nom}
              onChange={(e) => updateTechnicien({ nom: e.target.value })}
              placeholder="Ex : Julien Martin"
            />
          </label>
          <span className="hint">Ce nom s'affiche automatiquement au-dessus du client dans chaque rapport et sur les PDF.</span>
        </section>

        <section className="card">
          <h3>Informations de l'entreprise</h3>
          <label>Nom de l'entreprise
            <input value={draft.entreprise.nom} onChange={(e) => updateEntreprise({ nom: e.target.value })} placeholder="Ex : TECHNI-PAC SARL" />
          </label>
          <div className="field-col mt">
            Adresse (rue)
            <AdresseInput
              value={draft.entreprise.adresse}
              onChange={(v) => updateEntreprise({ adresse: v })}
              onSelectAdresse={(p) => updateEntreprise({
                adresse: p.name,
                codePostalVille: [p.postcode, p.city].filter(Boolean).join(" "),
              })}
              placeholder="Ex : 450 Route des Grottes"
            />
          </div>
          <label className="mt">Code postal et ville
            <input value={draft.entreprise.codePostalVille} onChange={(e) => updateEntreprise({ codePostalVille: e.target.value })} placeholder="Ex : 64800 Lestelle-Bétharram" />
          </label>
          <div className="form-grid">
            <label>Téléphone
              <input value={draft.entreprise.telephone} onChange={(e) => updateEntreprise({ telephone: formaterTelephone(e.target.value) })} inputMode="tel" placeholder="05 58 00 00 00" />
            </label>
            <label>Email
              <input value={draft.entreprise.email} onChange={(e) => updateEntreprise({ email: e.target.value })} placeholder="contact@entreprise.fr" />
            </label>
          </div>
          <label>N° Attestation de capacité
            <input value={draft.entreprise.attestationCapacite} onChange={(e) => updateEntreprise({ attestationCapacite: e.target.value })} placeholder="Ex : SQ016665" />
          </label>
          <label>SIRET / n° TVA
            <input value={draft.entreprise.siret} onChange={(e) => updateEntreprise({ siret: e.target.value })} placeholder="Ex : 123 456 789 00012" />
          </label>
          <label>Forme juridique et capital
            <input value={draft.entreprise.formeJuridique || ""} onChange={(e) => updateEntreprise({ formeJuridique: e.target.value })} placeholder="Ex : SARLU" />
          </label>
          <label>Médiateur de la consommation
            <input value={draft.entreprise.mediateurNom ?? MEDIATEUR_DEFAUT.nom} onChange={(e) => updateEntreprise({ mediateurNom: e.target.value })} placeholder={MEDIATEUR_DEFAUT.nom} />
          </label>
          <label>Coordonnées du médiateur
            <input value={draft.entreprise.mediateurCoordonnees ?? MEDIATEUR_DEFAUT.coordonnees} onChange={(e) => updateEntreprise({ mediateurCoordonnees: e.target.value })} placeholder={MEDIATEUR_DEFAUT.coordonnees} />
          </label>
          <span className="hint">Ces informations alimentent les contrats de maintenance générés depuis les fiches clients. Le médiateur n'apparaît que sur les contrats des particuliers.</span>

          <div className="block mt">
            <SinglePhotoField label="Logo de l'entreprise" value={draft.entreprise.logo} onChange={(logo) => updateEntreprise({ logo })} />
          </div>
          <div className="block mt">
            <TamponField value={draft.entreprise.tampon || ""} onChange={(tampon) => updateEntreprise({ tampon })} />
          </div>

          <label className="block mt">Clause de pied de page
            <textarea
              rows={3}
              value={draft.entreprise.clausePied}
              onChange={(e) => updateEntreprise({ clausePied: e.target.value })}
              placeholder="Ex : Garantie pièces et main d'œuvre 2 ans. TVA non applicable, art. 293 B du CGI."
            />
          </label>
          <span className="hint">Le logo et cette clause apparaissent sur les 3 types de rapports exportés en PDF (logo en en-tête, clause en pied de page).</span>
        </section>
      </div>

      <section className="card">
        <h3>Apparence</h3>
        <p className="hint">
          Le mode sombre repose les yeux en atelier et le soir ; le mode clair reste plus lisible
          en plein soleil. Choisis aussi la couleur de l'application. Ces choix valent pour cet appareil seulement.
        </p>
        <div className="theme-choix">
          <button
            type="button"
            className={"theme-option" + (theme === "sombre" ? " actif" : "")}
            onClick={() => setTheme("sombre")}
          >
            Sombre
          </button>
          <button
            type="button"
            className={"theme-option" + (theme === "clair" ? " actif" : "")}
            onClick={() => setTheme("clair")}
          >
            Clair
          </button>
        </div>
        <div className="accent-choix" role="group" aria-label="Couleur de l'application">
          {ACCENTS.map((a) => (
            <button
              key={a.id}
              type="button"
              className={"accent-option accent-" + a.id + (accent === a.id ? " actif" : "")}
              aria-pressed={accent === a.id}
              onClick={() => setAccent && setAccent(a.id)}
            >
              <span className="accent-pastille" aria-hidden="true" />
              {a.label}
            </button>
          ))}
        </div>
        <ReglagesAccueil onRevoir={onRevoirAccueil} />
      </section>

      <NotificationsSection
        heures={draft.notifications}
        onChangeHeures={(h) => { setDraft((d) => ({ ...d, notifications: { ...(d.notifications || {}), ...h } })); setSaved(false); }}
      />
      <GmailSection />
      {oneDrive && <OneDriveSection etat={oneDrive.etat} onChange={oneDrive.rafraichir} />}
      <IncidentsSection />

      <MemoireAssistant
        memoire={settings.memoireAssistant || []}
        onChange={(liste) => setSettings({ ...settings, memoireAssistant: liste })}
      />

      <Rubrique id="regles" titre="Règles de classement" resume={n(listeRegles.length, "règle")} ouverte={rubrique === "regles"} onBasculer={basculer}>
        <ReglesClassement
        liste={draft.reglesClassementListe || REGLES_CLASSEMENT_DEFAUT_LISTE}
        onChange={(liste) => { reglesModifiees.current = true; setDraft((d) => ({ ...d, reglesClassementListe: liste })); setSaved(false); }}
        oneDriveConnecte={!!oneDrive?.etat?.connecte}
        />
      </Rubrique>

      <ReglagesSumup mode={draft.sumup?.mode || "terminal"} onMode={(mode) => { setDraft((d) => ({ ...d, sumup: { ...(d.sumup || {}), mode } })); setSaved(false); }} />

      <section className="card">
        <h3>Facturation Pennylane</h3>
        <p className="hint">
          Une fois activée, chaque intervention de mise en service ou d'entretien enregistrée <strong>sans devis à effectuer</strong> crée
          automatiquement la facture correspondante dans Pennylane. Le statut payé/impayé se met ensuite à jour automatiquement dans l'onglet
          Facturation. La connexion technique (clé API) est configurée séparément côté Supabase — voir le README du projet.
        </p>
        <label className="check-inline">
          <input type="checkbox" checked={!!draft.pennylane?.active} onChange={(e) => updatePennylane({ active: e.target.checked })} />
          Activer la synchronisation automatique avec Pennylane
        </label>
        {draft.pennylane?.active && (
          <label className="block mt">Taux de TVA par défaut appliqué aux factures
            <select value={codeTvaPennylane(draft.pennylane?.tvaParDefaut) || "FR_200"} onChange={(e) => updatePennylane({ tvaParDefaut: e.target.value })}>
              <option value="FR_200">20 % (taux normal)</option>
              <option value="FR_100">10 % (taux intermédiaire)</option>
              <option value="FR_55">5,5 % (taux réduit)</option>
              <option value="FR_021">2,1 % (taux particulier)</option>
            </select>
            <span className="hint">Valeur pré-sélectionnée dans chaque rapport — vous pouvez toujours choisir un autre taux directement sur un rapport si besoin.</span>
          </label>
        )}
        {draft.pennylane?.active && onMajFichesPennylane && (
          <div className="block mt">
            <button type="button" className="btn-ghost small" disabled={majFichesPennylane?.enCours || !nbFichesPennylane} onClick={onMajFichesPennylane}>
              <Icon name="sync" size={14} /> Mettre à jour les fiches clients dans Pennylane ({nbFichesPennylane || 0})
            </button>
            <span className="hint">
              Pour chaque client déjà facturé via TECHNI-PAC (et qui a un e-mail) : remet ses coordonnées du logiciel sur sa fiche Pennylane,
              comme à chaque facture, et l'ajoute dans l'onglet « Contacts » (nom, prénom, e-mail, téléphone) s'il n'y est pas déjà. Les
              contacts saisis à la main dans Pennylane ne sont pas touchés. Les nouveaux clients reçoivent leur contact à leur première facture.
            </span>
            {majFichesPennylane && (
              <p className="hint montant-ttc">
                {majFichesPennylane.enCours ? "En cours… " : "Terminé : "}
                {majFichesPennylane.faits} / {majFichesPennylane.total} fiche{majFichesPennylane.total > 1 ? "s" : ""} à jour
                {majFichesPennylane.erreurs ? ` · ${majFichesPennylane.erreurs} en échec` : ""}
              </p>
            )}
          </div>
        )}
      </section>

      <Rubrique id="tableaux" titre="Modèles de tableaux" resume={n((draft.tableaux || []).length, "modèle")} ouverte={rubrique === "tableaux"} onBasculer={basculer}>
        <p className="hint">Créez des trames de tableau réutilisables (ex : relevés de pressions). Elles seront proposées lors de la création d'un rapport de mise en service — vous pourrez toujours les modifier librement une fois insérées.</p>
        {(draft.tableaux || []).length === 0 && <p className="empty">Aucun modèle créé pour le moment.</p>}
        {(draft.tableaux || []).map((t) => (
          <ModeleRepliable
            key={t.id}
            nom={t.nom}
            details={`${n(t.rows.length, "ligne")} × ${n(t.rows[0]?.length || 0, "colonne")}`}
            ouvert={modeleOuvert === t.id}
            onBasculer={() => setModeleOuvert((m) => (m === t.id ? null : t.id))}
          >
            <TemplateTableEditor template={t} onChange={(next) => updateTableau(t.id, next)} onRemove={() => removeTableau(t.id)} />
          </ModeleRepliable>
        ))}
        <button type="button" className="btn-ghost small" onClick={addTableau}><Icon name="plus" size={14} /> Ajouter un modèle de tableau</button>
      </Rubrique>

      <Rubrique id="checklists" titre="Modèles de checklist" resume={n((draft.checklists || []).length, "modèle")} ouverte={rubrique === "checklists"} onBasculer={basculer}>
        <p className="hint">Créez des checklists réutilisables. Elles seront proposées dans les rapports du type choisi — vous pourrez toujours les modifier librement une fois insérées.</p>
        {(draft.checklists || []).length === 0 && <p className="empty">Aucun modèle créé pour le moment.</p>}
        {(draft.checklists || []).map((t) => (
          <ModeleRepliable
            key={t.id}
            nom={t.nom}
            details={`${TYPES_RAPPORT[t.type || "entretien"] || ""} · ${n((t.items || []).length, "point")}`}
            ouvert={modeleOuvert === t.id}
            onBasculer={() => setModeleOuvert((m) => (m === t.id ? null : t.id))}
          >
            <ChecklistTemplateEditor template={t} onChange={(next) => updateChecklistTpl(t.id, next)} onRemove={() => removeChecklistTpl(t.id)} />
          </ModeleRepliable>
        ))}
        <button type="button" className="btn-ghost small" onClick={addChecklistTpl}><Icon name="plus" size={14} /> Ajouter un modèle de checklist</button>
      </Rubrique>

      <div className="form-actions">
        {saved && <span className="pill pill-ok"><Icon name="check" size={13} /> Modifications enregistrées</span>}
        <button className="btn-primary" onClick={handleSave}>Enregistrer les modifications</button>
      </div>
    </div>
  );
}

/* Rubrique des Paramètres : une ligne (titre + résumé) qui se déplie au
   toucher (règles de classement et modèles), pour garder la page courte. */
function Rubrique({ id, titre, resume, ouverte, onBasculer, children }) {
  const ref = useRef(null);
  useEffect(() => {
    if (ouverte && ref.current) ref.current.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [ouverte]);
  return (
    <section ref={ref} className={"card rubrique" + (ouverte ? " ouverte" : "")}>
      <button type="button" className="rubrique-tete" onClick={() => onBasculer(id)} aria-expanded={ouverte}>
        <span className="rubrique-titres">
          <span className="rubrique-titre">{titre}</span>
          {resume && <span className="rubrique-resume">{resume}</span>}
        </span>
        <span className="rubrique-chevron"><Icon name="chevronDown" size={18} /></span>
      </button>
      {ouverte && <div className="rubrique-corps">{children}</div>}
    </section>
  );
}

// Un modèle (tableau ou checklist) replié sur une ligne : son nom et un résumé.
function ModeleRepliable({ nom, details, ouvert, onBasculer, children }) {
  return (
    <div className={"modele-repliable" + (ouvert ? " ouvert" : "")}>
      <button type="button" className="modele-tete" onClick={onBasculer} aria-expanded={ouvert}>
        <span className="rubrique-titres">
          <span className="modele-nom">{nom || "Modèle sans nom"}</span>
          <span className="rubrique-resume">{details}</span>
        </span>
        <span className="rubrique-chevron"><Icon name="chevronDown" size={16} /></span>
      </button>
      {ouvert && <div className="modele-corps">{children}</div>}
    </div>
  );
}

/* Suppression d'une colonne de tableau : une poubelle au-dessus de chaque
   colonne (écran large) ou un menu « Supprimer une colonne » (téléphone, où
   les colonnes s'affichent les unes sous les autres). */
function retirerColonne(rows, c) {
  return rows.map((row) => row.filter((_, ci) => ci !== c));
}
function confirmerRetraitColonne(rows, c) {
  const remplie = rows.some((row) => String(row[c] ?? "").trim());
  return !remplie || window.confirm(`Supprimer la colonne ${c + 1} et ce qu'elle contient ?`);
}
function nomColonne(rows, c) {
  const entete = String(rows[0]?.[c] ?? "").trim();
  return `Colonne ${c + 1}${entete ? " — " + (entete.length > 28 ? entete.slice(0, 28) + "…" : entete) : ""}`;
}
function LigneSupprColonnes({ rows, onRetirer }) {
  const nb = rows[0]?.length || 0;
  if (nb < 2) return null;
  return (
    <tr className="table-col-actions">
      {Array.from({ length: nb }, (_, c) => (
        <td key={c}>
          <button type="button" className="icon-btn" onClick={() => onRetirer(c)} title={"Supprimer la " + nomColonne(rows, c).toLowerCase()}>
            <Icon name="trash" size={12} />
          </button>
        </td>
      ))}
      <td className="table-row-actions" />
    </tr>
  );
}
function MenuSupprColonne({ rows, onRetirer }) {
  const nb = rows[0]?.length || 0;
  if (nb < 2) return null;
  return (
    <select className="table-col-menu" value="" onChange={(e) => { if (e.target.value !== "") onRetirer(Number(e.target.value)); }}>
      <option value="">− Colonne…</option>
      {Array.from({ length: nb }, (_, c) => <option key={c} value={c}>Supprimer la {nomColonne(rows, c).replace(/^C/, "c")}</option>)}
    </select>
  );
}

function TemplateTableEditor({ template, onChange, onRemove, libelleNom = "Nom du modèle", libelleSuppr = "Supprimer le modèle" }) {
  const updateCell = (r, c, val) => {
    const rows = template.rows.map((row, ri) => (ri === r ? row.map((cell, ci) => (ci === c ? val : cell)) : row));
    onChange({ ...template, rows });
  };
  const addRow = () => {
    const cols = template.rows[0]?.length || 2;
    onChange({ ...template, rows: [...template.rows, Array(cols).fill("")] });
  };
  const addCol = () => onChange({ ...template, rows: template.rows.map((row) => [...row, ""]) });
  const removeRow = (r) => onChange({ ...template, rows: template.rows.filter((_, ri) => ri !== r) });
  const removeCol = (c) => { if (confirmerRetraitColonne(template.rows, c)) onChange({ ...template, rows: retirerColonne(template.rows, c) }); };

  return (
    <div className="table-editor">
      <label>{libelleNom}
        <input value={template.nom} onChange={(e) => onChange({ ...template, nom: e.target.value })} placeholder="Ex : Relevés frigorifiques" />
      </label>
      <table className="editable-table">
        <tbody>
          <LigneSupprColonnes rows={template.rows} onRetirer={removeCol} />
          {template.rows.map((row, ri) => (
            <tr key={ri}>
              {row.map((cell, ci) => (
                <td key={ci}><input value={cell} onChange={(e) => updateCell(ri, ci, e.target.value)} /></td>
              ))}
              <td className="table-row-actions">
                <button type="button" className="icon-btn" onClick={() => removeRow(ri)}><Icon name="trash" size={13} /></button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="table-actions">
        <button type="button" className="btn-ghost small" onClick={addRow}>+ Ligne</button>
        <button type="button" className="btn-ghost small" onClick={addCol}>+ Colonne</button>
        <MenuSupprColonne rows={template.rows} onRetirer={removeCol} />
        <button type="button" className="btn-ghost small" onClick={onRemove}>{libelleSuppr}</button>
      </div>
    </div>
  );
}

/* ---------- Daikin ----------
   Fiches de relevés à joindre aux rapports faits dans le logiciel Daikin :
   on choisit un modèle (mise en service PAC air/eau, climatisation,
   entretien…), on remplit les tableaux, et on sort un PDF propre (même
   qualité que les rapports). Les modèles et les fiches enregistrées sont
   gardés dans les paramètres, donc sur tous les appareils. */
/* Relevés aérauliques : une ligne par pièce (volume, débit théorique) et,
   dans chaque pièce, autant de grilles que voulu (soufflage ou reprise,
   surface, débit mini, débit maxi). Les totaux sont calculés par pièce et
   par sens, puis pour toute l'installation. */
const SENS_GRILLE = ["Soufflage", "Reprise"];
const grilleVide = (sens = "Soufflage") => ({ sens, surface: "", mini: "", maxi: "", temp: "" });
const pieceVide = (nom = "") => ({ nom, volume: "", debitTheo: "", grilles: [grilleVide()] });
const tableAerauliqueVide = (pieces = ["Séjour", "Chambre 1"]) => ({ type: "aeraulique", nom: "Relevés aérauliques", pieces: pieces.map(pieceVide) });
const nombreAero = (v) => { const n = parseFloat(String(v ?? "").replace(/\s/g, "").replace(",", ".")); return Number.isFinite(n) ? n : null; };
const nbFr = (n) => (n == null ? "" : (Math.round(n * 10) / 10).toLocaleString("fr-FR"));
function totauxGrilles(grilles) {
  return SENS_GRILLE.map((sens) => {
    const gs = (grilles || []).filter((g) => (g.sens || "Soufflage") === sens);
    const somme = (k) => { const v = gs.map((g) => nombreAero(g[k])).filter((n) => n != null); return v.length ? v.reduce((a, b) => a + b, 0) : null; };
    return { sens, nb: gs.length, mini: somme("mini"), maxi: somme("maxi") };
  }).filter((t) => t.nb > 0);
}
const totauxAerauliques = (pieces) => totauxGrilles((pieces || []).flatMap((pc) => pc.grilles || []));

/* Relevés de fonctionnement : un bloc « Unité » (températures d'eau, Delta T
   calculé) puis un bloc par circuit frigorifique. Chaque bloc peut recevoir
   des lignes en plus. */
const CHAMPS_UNITE = [["text", "T° extérieure", "°C"], ["depart", "T° départ d'eau", "°C"], ["retour", "T° retour d'eau", "°C"]];
const CHAMPS_CIRCUIT = [
  ["capacite", "Capacité", "%"], ["pEvap", "P évaporation", "kPa"], ["pCond", "P condensation", "kPa"],
  ["tEvap", "T° évaporation", "°C"], ["tCond", "T° condensation", "°C"], ["tAsp", "T° aspiration", "°C"],
  ["tRef", "T° refoulement", "°C"], ["ssh", "SSH (surchauffe aspiration)", "dK"], ["dsh", "DSH (surchauffe refoulement)", "dK"],
  ["exv", "Position EXV", "%"], ["fan", "Vitesse ventilateur", "%"],
];
const circuitVide = (n) => ({ nom: "Circuit " + n, valeurs: {}, extras: [] });
const uniteVide = (n) => ({ nom: n > 1 ? "Unité " + n : "Unité", valeurs: {}, extras: [] });
const tableFonctionnementVide = () => ({ type: "fonctionnement", nom: "Relevés de fonctionnement", unites: [uniteVide(1)], circuits: [circuitVide(1)] });
// Anciennes fiches : un seul bloc « unite ».
const unitesDe = (t) => (Array.isArray(t?.unites) ? t.unites : t?.unite ? [{ nom: "Unité", ...t.unite }] : []);
const deltaTUnite = (v) => {
  const d = nombreAero(v?.depart), r = nombreAero(v?.retour);
  return d == null || r == null ? null : Math.abs(d - r);
};
const copieBloc = (b, vider) => ({ ...b, valeurs: vider ? {} : { ...(b?.valeurs || {}) }, extras: (b?.extras || []).map((x) => ({ ...x, valeur: vider ? "" : x.valeur })) });

const L = (...cellules) => cellules;
const MODELES_DAIKIN_DEFAUT = [
  {
    id: "dk-altherma", nom: "Mise en service PAC air/eau (Altherma)",
    tables: [
      { nom: "Relevés hydrauliques", rows: [L("Mesure", "Valeur", "Unité"), L("Pression du circuit d'eau", "", "bar"), L("T° départ eau", "", "°C"), L("T° retour eau", "", "°C"), L("Écart départ / retour (ΔT)", "", "K"), L("Débit", "", "l/min"), L("T° eau chaude sanitaire", "", "°C")] },
      { nom: "Relevés frigorifiques", rows: [L("Mesure", "Valeur", "Unité"), L("Haute pression", "", "bar"), L("Basse pression", "", "bar"), L("T° de refoulement", "", "°C"), L("T° d'aspiration", "", "°C"), L("Surchauffe", "", "K"), L("Sous-refroidissement", "", "K")] },
      { nom: "Relevés électriques et conditions", rows: [L("Mesure", "Valeur", "Unité"), L("Tension d'alimentation", "", "V"), L("Intensité absorbée", "", "A"), L("T° extérieure", "", "°C"), L("T° intérieure", "", "°C")] },
    ],
  },
  {
    id: "dk-clim", nom: "Mise en service climatisation (split / multi-split / VRV)",
    tables: [
      { nom: "Relevés par unité intérieure", rows: [L("Unité", "Pièce", "T° reprise (°C)", "T° soufflage (°C)", "Écart (K)"), L("UI 1", "", "", "", ""), L("UI 2", "", "", "", ""), L("UI 3", "", "", "", "")] },
      { nom: "Relevés frigorifiques", rows: [L("Mesure", "Valeur", "Unité"), L("Haute pression", "", "bar"), L("Basse pression", "", "bar"), L("Surchauffe", "", "K"), L("Sous-refroidissement", "", "K")] },
      { nom: "Relevés électriques et conditions", rows: [L("Mesure", "Valeur", "Unité"), L("Tension d'alimentation", "", "V"), L("Intensité absorbée", "", "A"), L("T° extérieure", "", "°C")] },
    ],
  },
  {
    id: "dk-fonctionnement", nom: "Relevés de fonctionnement (PAC)",
    tables: [tableFonctionnementVide()],
  },
  {
    id: "dk-aeraulique", nom: "Relevés aérauliques (gainable / VMC)",
    tables: [tableAerauliqueVide(["Séjour", "Chambre 1", "Chambre 2"])],
  },
  {
    id: "dk-entretien", nom: "Entretien annuel",
    tables: [
      { nom: "Relevés de fonctionnement", rows: [L("Mesure", "Valeur", "Unité"), L("Haute pression", "", "bar"), L("Basse pression", "", "bar"), L("T° départ / soufflage", "", "°C"), L("T° retour / reprise", "", "°C"), L("Intensité absorbée", "", "A"), L("T° extérieure", "", "°C")] },
      { nom: "Contrôle d'étanchéité", rows: [L("Point contrôlé", "Méthode", "Résultat"), L("Raccords unité extérieure", "Détecteur électronique", ""), L("Raccords unité(s) intérieure(s)", "Détecteur électronique", ""), L("Vannes de service", "Détecteur électronique", "")] },
    ],
  },
];
const copieTables = (tables) => (tables || []).map((t) => (t.type === "fonctionnement"
  ? { type: "fonctionnement", nom: t.nom || "", unites: unitesDe(t).map((u) => copieBloc(u)), circuits: (t.circuits || []).map((c) => copieBloc(c)) }
  : t.type === "aeraulique"
  ? { type: "aeraulique", nom: t.nom || "", pieces: (t.pieces || []).map((pc) => ({ ...pc, grilles: (pc.grilles || []).map((g) => ({ ...g })) })) }
  : { nom: t.nom || "", rows: (t.rows || []).map((r) => [...r]) }));

const aujourdhuiFr = () => new Date().toLocaleDateString("fr-FR");
function nouvelleFicheDaikin(modele) {
  return {
    id: "fd" + Date.now().toString(36), modeleId: modele?.id || "", titre: modele?.nom || "Fiche de relevés",
    numero: "", client: "", site: "", date: aujourdhuiFr(),
    ueModele: "", ueSerie: "", uiModele: "", uiSerie: "", fluide: "",
    tables: copieTables(modele?.tables), observations: "", enTete: false,
  };
}

function fonctionnementHtml(t) {
  const cg = '<colgroup><col style="width:52%"><col style="width:30%"><col style="width:18%"></colgroup>';
  const bloc = (titre, sousTitre, champs, b, avant = []) => {
    const v = b?.valeurs || {};
    const lignes = [...avant, ...champs.map(([k, lib, u]) => [lib, v[k], u]), ...(b?.extras || []).map((x) => [x.libelle, x.valeur, x.unite])]
      .filter(([lib, val]) => String(val ?? "").trim() !== "" || (lib && lib.startsWith("__")));
    if (!lignes.length) return "";
    return `<div class="pdf-bloc-insecable"><table class="pdf-table pdf-aero pdf-fct">${cg}<thead>
      <tr class="pdf-aero-piece"><th colspan="3">${escapeHtml(titre)}${sousTitre ? `<span>${escapeHtml(sousTitre)}</span>` : ""}</th></tr>
      <tr><th>Mesure</th><th>Valeur</th><th>Unité</th></tr></thead><tbody>${lignes
      .map(([lib, val, u, gras]) => `<tr${gras ? ' class="pdf-aero-total"' : ""}><td>${escapeHtml(lib || "")}</td><td>${escapeHtml(val ?? "")}</td><td>${escapeHtml(u || "")}</td></tr>`).join("")}</tbody></table></div>`;
  };
  let html = t.nom ? `<h3 class="pdf-table-title">${escapeHtml(t.nom)}</h3>` : "";
  unitesDe(t).forEach((un, i) => {
    const dt = deltaTUnite(un.valeurs);
    const uniteHtml = bloc(un.nom || "Unité " + (i + 1), "", CHAMPS_UNITE, un);
    html += dt == null ? uniteHtml : uniteHtml.replace("</tbody>", `<tr class="pdf-aero-total"><td>Delta T</td><td>${nbFr(dt)}</td><td>K</td></tr></tbody>`);
  });
  (t.circuits || []).forEach((c, i) => { html += bloc(c.nom || "Circuit " + (i + 1), "", CHAMPS_CIRCUIT, c); });
  return html;
}

function aerauliqueHtml(t) {
  const pieces = (t.pieces || []).filter((pc) => pc.nom || (pc.grilles || []).some((g) => g.surface || g.mini || g.maxi) || pc.volume || pc.debitTheo);
  if (!pieces.length) return "";
  const u = (v, unite) => (String(v ?? "").trim() ? `${escapeHtml(v)} ${unite}` : "—");
  const ligneTotal = (tot, classe) => `<tr class="${classe}"><td colspan="3">Total ${tot.sens.toLowerCase()} (${tot.nb} grille${tot.nb > 1 ? "s" : ""})</td><td>${tot.mini == null ? "—" : nbFr(tot.mini)}</td><td>${tot.maxi == null ? "—" : nbFr(tot.maxi)}</td><td></td></tr>`;
  let html = t.nom ? `<h3 class="pdf-table-title">${escapeHtml(t.nom)}</h3>` : "";
  pieces.forEach((pc, i) => {
    html += `<div class="pdf-bloc-insecable"><table class="pdf-table pdf-aero"><colgroup><col style="width:13%"><col style="width:15%"><col style="width:17%"><col style="width:19%"><col style="width:19%"><col style="width:17%"></colgroup><thead>
      <tr class="pdf-aero-piece"><th colspan="6">${escapeHtml(pc.nom || "Pièce " + (i + 1))}<span>Volume : ${u(pc.volume, "m³")} · Débit théorique : ${u(pc.debitTheo, "m³/h")}</span></th></tr>
      <tr><th>Grille</th><th>Type</th><th>Surface (m²)</th><th>Débit mini (m³/h)</th><th>Débit maxi (m³/h)</th><th>T° soufflage (°C)</th></tr></thead><tbody>${(pc.grilles || [])
      .map((g, j) => `<tr><td>Grille ${j + 1}</td><td>${escapeHtml(g.sens || "Soufflage")}</td><td>${escapeHtml(g.surface || "")}</td><td>${escapeHtml(g.mini || "")}</td><td>${escapeHtml(g.maxi || "")}</td><td>${(g.sens || "Soufflage") === "Soufflage" ? escapeHtml(g.temp || "") : "—"}</td></tr>`).join("")}${totauxGrilles(pc.grilles)
      .map((tot) => ligneTotal(tot, "pdf-aero-total")).join("")}</tbody></table></div>`;
  });
  const glob = totauxAerauliques(pieces);
  if (pieces.length > 1 && glob.length) {
    html += `<div class="pdf-bloc-insecable"><table class="pdf-table pdf-aero"><colgroup><col style="width:13%"><col style="width:15%"><col style="width:17%"><col style="width:19%"><col style="width:19%"><col style="width:17%"></colgroup><thead><tr class="pdf-aero-piece"><th colspan="6">Total de l'installation<span>${pieces.length} pièces</span></th></tr><tr><th colspan="3"></th><th>Débit mini (m³/h)</th><th>Débit maxi (m³/h)</th><th></th></tr></thead><tbody>${glob
      .map((tot) => ligneTotal(tot, "pdf-aero-total pdf-aero-global")).join("")}</tbody></table></div>`;
  }
  return html;
}

function buildDaikinHtml(fiche, settings) {
  const f = fiche || {};
  let body = f.enTete ? entetePdfHtml(settings?.entreprise || {}) : "";
  body += `<h1>${escapeHtml(f.titre || "Fiche de relevés")}</h1>`;
  const infos = [
    ["N° d'intervention", f.numero], ["Client", f.client], ["Adresse du site", f.site], ["Date", f.date],
    ["Technicien", settings?.technicien?.nom],
    ["Unité extérieure", [f.ueModele, f.ueSerie && "n° " + f.ueSerie].filter(Boolean).join(" — ")],
    ["Unité intérieure", [f.uiModele, f.uiSerie && "n° " + f.uiSerie].filter(Boolean).join(" — ")],
    ["Fluide frigorigène", f.fluide],
  ].filter(([, v]) => v && String(v).trim());
  if (infos.length) {
    body += `<div class="pdf-bloc-insecable"><table class="pdf-table pdf-infos"><tbody>${infos
      .map(([k, v]) => `<tr><td class="pdf-infos-cle">${escapeHtml(k)}</td><td>${escapeHtml(v)}</td></tr>`).join("")}</tbody></table></div>`;
  }
  (f.tables || []).filter((t) => t.type === "aeraulique" || t.type === "fonctionnement" || (t.rows || []).length).forEach((t) => {
    if (t.type === "aeraulique") { body += aerauliqueHtml(t); return; }
    if (t.type === "fonctionnement") { body += fonctionnementHtml(t); return; }
    const titre = t.nom ? `<h3 class="pdf-table-title">${escapeHtml(t.nom)}</h3>` : "";
    body += `<div class="pdf-bloc-insecable">${titre}<table class="pdf-table pdf-daikin"><thead><tr>${t.rows[0]
      .map((c) => `<th>${escapeHtml(c)}</th>`).join("")}</tr></thead><tbody>${t.rows.slice(1)
      .map((row) => `<tr>${row.map((c) => `<td>${escapeHtml(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  });
  if (String(f.observations || "").trim()) body += `<div class="pdf-bloc-insecable"><h3 class="pdf-section-title">Observations</h3><div class="pdf-texte-libre">${nl2br(String(f.observations).trim())}</div></div>`;
  const nom = ["Daikin", f.titre, f.client, String(f.date || "").replace(/\//g, "-")].filter(Boolean).join(" - ");
  return documentPdfHtml(escapeHtml(nom), body).replace("</style>", `  .pdf-infos-cle { width: 34%; font-weight: 600; background: #F4F6F5; }
  .pdf-daikin th { border: 1px solid #C7D0CE; padding: 7px 9px; background: #1B2733; color: #fff; text-align: left; font-weight: 600; }
  .pdf-daikin td:not(:first-child), .pdf-daikin th:not(:first-child) { text-align: center; }
  .pdf-aero { margin-bottom: 10px; table-layout: fixed; width: 100%; }
  .pdf-aero th { border: 1px solid #C7D0CE; padding: 6px 8px; background: #E9EEF2; color: #1B2733; font-weight: 600; text-align: center; }
  .pdf-aero th:first-child { text-align: left; }
  .pdf-aero .pdf-aero-piece th { background: #1B2733; color: #fff; text-align: left; font-size: 1.05em; }
  .pdf-aero .pdf-aero-piece th span { float: right; font-weight: 400; font-size: 0.9em; opacity: 0.9; }
  .pdf-aero td { text-align: center; }
  .pdf-aero td:first-child { text-align: left; }
  .pdf-aero .pdf-aero-total td { font-weight: 700; background: #F4F6F5; }
  .pdf-aero .pdf-aero-total td:first-child { text-align: right; }
  .pdf-aero .pdf-aero-global td { background: #E3F0FA; }
  .pdf-fct td:first-child { text-align: left; }
  .pdf-fct .pdf-aero-total td:first-child { text-align: left; }
</style>`);
}

function BlocFonctionnement({ titre, onTitre, champs, bloc, onChange, onRemove, apres }) {
  const v = bloc?.valeurs || {};
  const extras = bloc?.extras || [];
  const majV = (k, val) => onChange({ ...bloc, valeurs: { ...v, [k]: val } });
  const majX = (i, maj) => onChange({ ...bloc, extras: extras.map((x, j) => (j === i ? { ...x, ...maj } : x)) });
  return (
    <div className="aero-piece fct-bloc">
      <div className="fct-tete">
        {onTitre ? <input className="fct-titre" value={titre} onChange={(e) => onTitre(e.target.value)} aria-label="Nom du circuit" /> : <strong className="fct-titre-fixe">{titre}</strong>}
        {onRemove && <button type="button" className="icon-btn" title="Supprimer" onClick={onRemove}><Icon name="trash" size={14} /></button>}
      </div>
      <table className="editable-table fct-table">
        <tbody>
          {champs.map(([k, lib, u]) => (
            <tr key={k}>
              <td className="fct-lib">{lib}</td>
              <td><input inputMode="decimal" value={v[k] || ""} onChange={(e) => majV(k, e.target.value)} /></td>
              <td className="fct-unite">{u}</td>
              <td />
            </tr>
          ))}
          {extras.map((x, i) => (
            <tr key={"x" + i}>
              <td><input value={x.libelle} onChange={(e) => majX(i, { libelle: e.target.value })} placeholder="Mesure" /></td>
              <td><input inputMode="decimal" value={x.valeur} onChange={(e) => majX(i, { valeur: e.target.value })} /></td>
              <td><input className="fct-unite-input" value={x.unite} onChange={(e) => majX(i, { unite: e.target.value })} placeholder="Unité" /></td>
              <td className="table-row-actions"><button type="button" className="icon-btn" title="Supprimer la ligne" onClick={() => onChange({ ...bloc, extras: extras.filter((_, j) => j !== i) })}><Icon name="trash" size={13} /></button></td>
            </tr>
          ))}
          {apres}
        </tbody>
      </table>
      <button type="button" className="btn-ghost small" onClick={() => onChange({ ...bloc, extras: [...extras, { libelle: "", valeur: "", unite: "" }] })}>+ Ligne</button>
    </div>
  );
}

function TableFonctionnement({ table, onChange, onRemove }) {
  const circuits = table.circuits || [];
  const unites = unitesDe(table);
  const majUnite = (i, u) => onChange({ ...table, unite: undefined, unites: unites.map((x, j) => (j === i ? u : x)) });
  const majCircuit = (i, c) => onChange({ ...table, circuits: circuits.map((x, j) => (j === i ? c : x)) });
  return (
    <div className="template-table aero">
      <div className="aero-tete">
        <input className="aero-titre" value={table.nom || ""} onChange={(e) => onChange({ ...table, nom: e.target.value })} placeholder="Titre du tableau" aria-label="Titre du tableau" />
        <button type="button" className="btn-ghost small" onClick={onRemove}>Supprimer le tableau</button>
      </div>
      {unites.map((un, i) => {
        const dt = deltaTUnite(un.valeurs);
        return (
          <BlocFonctionnement key={"u" + i} titre={un.nom} onTitre={(nom) => majUnite(i, { ...un, nom })} champs={CHAMPS_UNITE} bloc={un}
            onChange={(nu) => majUnite(i, nu)} onRemove={() => onChange({ ...table, unite: undefined, unites: unites.filter((_, j) => j !== i) })}
            apres={<tr className="aero-total"><td className="fct-lib">Delta T (calculé)</td><td>{dt == null ? "—" : nbFr(dt)}</td><td className="fct-unite">K</td><td /></tr>} />
        );
      })}
      <button type="button" className="btn-ghost small fct-ajout" onClick={() => onChange({ ...table, unite: undefined, unites: [...unites, uniteVide(unites.length + 1)] })}>+ Unité</button>
      {circuits.map((c, i) => (
        <BlocFonctionnement key={i} titre={c.nom} onTitre={(nom) => majCircuit(i, { ...c, nom })} champs={CHAMPS_CIRCUIT} bloc={c}
          onChange={(nc) => majCircuit(i, nc)} onRemove={() => onChange({ ...table, circuits: circuits.filter((_, j) => j !== i) })} />
      ))}
      <button type="button" className="btn-ghost small" onClick={() => onChange({ ...table, circuits: [...circuits, circuitVide(circuits.length + 1)] })}>+ Circuit</button>
    </div>
  );
}

function TableAeraulique({ table, onChange, onRemove }) {
  const pieces = table.pieces || [];
  const majPieces = (ps) => onChange({ ...table, pieces: ps });
  const majPiece = (i, maj) => majPieces(pieces.map((pc, j) => (j === i ? { ...pc, ...maj } : pc)));
  const majGrille = (i, k, maj) => majPiece(i, { grilles: pieces[i].grilles.map((g, j) => (j === k ? { ...g, ...maj } : g)) });
  const glob = totauxAerauliques(pieces);
  const texteTotal = (tot) => `${tot.mini == null ? "—" : nbFr(tot.mini)} / ${tot.maxi == null ? "—" : nbFr(tot.maxi)} m³/h`;
  return (
    <div className="template-table aero">
      <div className="aero-tete">
        <input className="aero-titre" value={table.nom || ""} onChange={(e) => onChange({ ...table, nom: e.target.value })} placeholder="Titre du tableau" aria-label="Titre du tableau" />
        <button type="button" className="btn-ghost small" onClick={onRemove}>Supprimer le tableau</button>
      </div>
      {pieces.map((pc, i) => (
        <div key={i} className="aero-piece">
          <div className="aero-piece-champs">
            <label>Pièce<input value={pc.nom} onChange={(e) => majPiece(i, { nom: e.target.value })} placeholder={"Pièce " + (i + 1)} /></label>
            <label>Volume (m³)<input inputMode="decimal" value={pc.volume} onChange={(e) => majPiece(i, { volume: e.target.value })} /></label>
            <label>Débit théorique (m³/h)<input inputMode="decimal" value={pc.debitTheo} onChange={(e) => majPiece(i, { debitTheo: e.target.value })} /></label>
            <button type="button" className="icon-btn" title="Supprimer la pièce" onClick={() => majPieces(pieces.filter((_, j) => j !== i))}><Icon name="trash" size={14} /></button>
          </div>
          <div className="table-scroll">
            <table className="editable-table aero-grilles">
              <thead><tr><th>Grille</th><th>Type</th><th>Surface (m²)</th><th>Débit mini (m³/h)</th><th>Débit maxi (m³/h)</th><th>T° soufflage (°C)</th><th /></tr></thead>
              <tbody>
                {pc.grilles.map((g, k) => (
                  <tr key={k}>
                    <td className="aero-num">{k + 1}</td>
                    <td>
                      <select value={g.sens || "Soufflage"} onChange={(e) => majGrille(i, k, { sens: e.target.value })}>
                        {SENS_GRILLE.map((x) => <option key={x}>{x}</option>)}
                      </select>
                    </td>
                    <td><input inputMode="decimal" value={g.surface} onChange={(e) => majGrille(i, k, { surface: e.target.value })} /></td>
                    <td><input inputMode="decimal" value={g.mini} onChange={(e) => majGrille(i, k, { mini: e.target.value })} /></td>
                    <td><input inputMode="decimal" value={g.maxi} onChange={(e) => majGrille(i, k, { maxi: e.target.value })} /></td>
                    <td>{(g.sens || "Soufflage") === "Soufflage"
                      ? <input inputMode="decimal" value={g.temp || ""} onChange={(e) => majGrille(i, k, { temp: e.target.value })} />
                      : <span className="aero-sans">—</span>}</td>
                    <td className="table-row-actions"><button type="button" className="icon-btn" title="Supprimer la grille" onClick={() => majPiece(i, { grilles: pc.grilles.filter((_, j) => j !== k) })}><Icon name="trash" size={13} /></button></td>
                  </tr>
                ))}
                {totauxGrilles(pc.grilles).map((tot) => (
                  <tr key={tot.sens} className="aero-total">
                    <td colSpan={3}>Total {tot.sens.toLowerCase()} ({tot.nb} grille{tot.nb > 1 ? "s" : ""})</td>
                    <td>{tot.mini == null ? "—" : nbFr(tot.mini)}</td>
                    <td>{tot.maxi == null ? "—" : nbFr(tot.maxi)}</td>
                    <td /><td />
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="table-actions">
            <button type="button" className="btn-ghost small" onClick={() => majPiece(i, { grilles: [...pc.grilles, grilleVide("Soufflage")] })}>+ Grille de soufflage</button>
            <button type="button" className="btn-ghost small" onClick={() => majPiece(i, { grilles: [...pc.grilles, grilleVide("Reprise")] })}>+ Grille de reprise</button>
          </div>
        </div>
      ))}
      <button type="button" className="btn-ghost small" onClick={() => majPieces([...pieces, pieceVide("")])}>+ Pièce</button>
      {pieces.length > 1 && glob.length > 0 && (
        <div className="aero-global">
          <strong>Total de l'installation (mini / maxi)</strong>
          {glob.map((tot) => <span key={tot.sens}>{tot.sens} : {texteTotal(tot)}</span>)}
        </div>
      )}
    </div>
  );
}

function Daikin({ settings, saveSettings, clients, fichesTable, upsertFiche, removeFiche, tableChargee, erreurTable }) {
  const daikin = settings?.daikin || {};
  /* Les modèles fournis qui arrivent avec une mise à jour s'ajoutent à ceux
     déjà enregistrés, sauf ceux que tu as supprimés toi-même. */
  const modelesSupprimes = Array.isArray(daikin.modelesSupprimes) ? daikin.modelesSupprimes : [];
  const modelesEnregistres = Array.isArray(daikin.modeles) ? daikin.modeles : [];
  const modeles = [
    ...modelesEnregistres,
    ...MODELES_DAIKIN_DEFAUT.filter((m) => !modelesEnregistres.some((x) => x.id === m.id) && !modelesSupprimes.includes(m.id)),
  ];
  const fichesReglages = Array.isArray(daikin.fiches) ? daikin.fiches : [];
  /* Les fiches sont gardées dans leur propre table (fiches_daikin), sans
     limite. Tant que la table n'existe pas, elles restent dans les
     paramètres comme avant. */
  const avecTable = !!upsertFiche && !erreurTable;
  const fiches = (avecTable ? [...(fichesTable || []), ...fichesReglages.filter((x) => !(fichesTable || []).some((y) => y.id === x.id))] : fichesReglages)
    .slice().sort((a, b) => (b.majLe || 0) - (a.majLe || 0));
  const [recherche, setRecherche] = useState("");
  const migration = useRef(false);
  useEffect(() => {
    if (!avecTable || !tableChargee || migration.current || !fichesReglages.length) return;
    migration.current = true;
    fichesReglages.forEach((x) => upsertFiche(x));
    saveSettings({ ...settings, daikin: { ...daikin, modeles, fiches: [] } });
  }, [avecTable, tableChargee, fichesReglages.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const q = recherche.trim().toLowerCase();
  const fichesAffichees = q ? fiches.filter((x) => [x.client, x.numero, x.titre, x.site, x.date].some((v) => String(v || "").toLowerCase().includes(q))) : fiches;
  const [fiche, setFiche] = useState(null);
  const [apercu, setApercu] = useState(null);
  const [message, setMessage] = useState("");
  const enregistrerDaikin = (maj) => saveSettings({ ...settings, daikin: { ...daikin, modeles, fiches: fichesReglages, ...maj } });
  const changer = (champ, valeur) => setFiche((f) => ({ ...f, [champ]: valeur }));
  const changerTable = (i, t) => setFiche((f) => ({ ...f, tables: f.tables.map((x, j) => (j === i ? t : x)) }));
  const dire = (t) => { setMessage(t); setTimeout(() => setMessage(""), 3000); };

  const choisirClient = (nom) => {
    const c = clients.find((x) => libelleClient(x) === nom || x.nom === nom);
    setFiche((f) => ({ ...f, client: nom, clientId: c ? c.id : undefined, site: f.site || (c ? [c.adresse].filter(Boolean).join(" ") : "") }));
  };
  const enregistrer = () => {
    const maj = { ...fiche, majLe: Date.now() };
    if (avecTable) upsertFiche(maj);
    else enregistrerDaikin({ fiches: [maj, ...fichesReglages.filter((x) => x.id !== maj.id)] });
    setFiche(maj);
    dire("Fiche enregistrée.");
  };
  const enregistrerModele = () => {
    const nom = window.prompt("Nom du modèle :", fiche.titre || "");
    if (!nom) return;
    const vide = copieTables(fiche.tables).map((t) => (t.type === "fonctionnement"
      ? { ...t, unites: t.unites.map((u) => copieBloc(u, true)), circuits: t.circuits.map((c) => copieBloc(c, true)) }
      : t.type === "aeraulique"
      ? { ...t, pieces: t.pieces.map((pc) => ({ ...pc, volume: "", debitTheo: "", grilles: pc.grilles.map((g) => grilleVide(g.sens)) })) }
      : { ...t, rows: t.rows.map((r, i) => (i === 0 ? r : r.map((c, j) => (j === 0 ? c : (/^(bar|°C|K|V|A|l\/min|kg|MΩ|%|Hz)$/.test(c) ? c : ""))))) }));
    enregistrerDaikin({ modeles: [...modeles.filter((m) => m.nom !== nom), { id: "dk" + Date.now().toString(36), nom, tables: vide }] });
    dire(`Modèle « ${nom} » enregistré.`);
  };
  const supprimerModele = (m) => {
    if (!window.confirm(`Supprimer le modèle « ${m.nom} » ?`)) return;
    enregistrerDaikin({ modeles: modeles.filter((x) => x.id !== m.id), modelesSupprimes: [...new Set([...modelesSupprimes, m.id])] });
  };
  const supprimerFiche = (x) => {
    if (!window.confirm("Supprimer cette fiche ?")) return;
    if (avecTable && (fichesTable || []).some((y) => y.id === x.id)) removeFiche(x.id);
    if (fichesReglages.some((y) => y.id === x.id)) enregistrerDaikin({ fiches: fichesReglages.filter((y) => y.id !== x.id) });
    if (fiche?.id === x.id) setFiche(null);
  };
  const dupliquer = (x) => setFiche({ ...x, id: "fd" + Date.now().toString(36), date: aujourdhuiFr(), majLe: undefined });

  return (
    <div className="daikin">
      <header className="page-head">
        <h1>Daikin</h1>
        <p>Tableaux de relevés à joindre en PDF à vos rapports Daikin</p>
      </header>

      {!fiche && (
        <>
          <section className="card">
            <h3>Nouvelle fiche</h3>
            <div className="daikin-modeles">
              {modeles.map((m) => (
                <div key={m.id} className="daikin-modele">
                  <button type="button" className="daikin-modele-choix" onClick={() => setFiche(nouvelleFicheDaikin(m))}>
                    <Icon name="report" size={18} />
                    <span><strong>{m.nom}</strong><small>{(m.tables || []).length} tableau{(m.tables || []).length > 1 ? "x" : ""} · {(m.tables || []).map((t) => t.nom).filter(Boolean).join(", ")}</small></span>
                  </button>
                  <button type="button" className="icon-btn" title="Supprimer ce modèle" onClick={() => supprimerModele(m)}><Icon name="trash" size={13} /></button>
                </div>
              ))}
              <button type="button" className="daikin-modele-choix vide" onClick={() => setFiche({ ...nouvelleFicheDaikin(null), tables: [{ nom: "Relevés", rows: [L("Mesure", "Valeur", "Unité"), L("", "", "")] }] })}>
                <Icon name="plus" size={18} /><span><strong>Fiche vierge</strong><small>Un tableau vide à composer</small></span>
              </button>
            </div>
          </section>

          <section className="card">
            <h3>Fiches enregistrées ({fiches.length})</h3>
            {erreurTable && <p className="hint">Les fiches sont gardées dans les paramètres en attendant la table « fiches_daikin » (fichier daikin.sql à exécuter dans Supabase).</p>}
            {fiches.length > 0 && (
              <input className="daikin-recherche" type="search" value={recherche} onChange={(e) => setRecherche(e.target.value)} placeholder="Rechercher un client, un n° d'intervention…" />
            )}
            {!fiches.length && <p className="hint">Aucune fiche pour l'instant.</p>}
            {q && !fichesAffichees.length && <p className="hint">Aucune fiche ne correspond.</p>}
            <ul className="list">
              {fichesAffichees.map((x) => (
                <li key={x.id} className="row">
                  <div className="clickable" style={{ flex: 1, cursor: "pointer" }} onClick={() => setFiche(x)}>
                    <div className="row-title">{x.client || "Client non renseigné"}</div>
                    <div className="row-sub">{x.numero ? "N° " + x.numero + " · " : ""}{x.date} · {x.titre}</div>
                  </div>
                  <div className="groupe-modifier">
                    <button type="button" className="btn-ghost small" onClick={() => setApercu(buildDaikinHtml(x, settings))}>PDF</button>
                    <button type="button" className="btn-ghost small" onClick={() => dupliquer(x)}>Dupliquer</button>
                    <button type="button" className="icon-btn" title="Supprimer" onClick={() => supprimerFiche(x)}><Icon name="trash" size={13} /></button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}

      {fiche && (
        <section className="card daikin-fiche">
          <div className="daikin-fiche-tete">
            <button type="button" className="btn-ghost small" onClick={() => setFiche(null)}>← Retour</button>
            <input className="daikin-titre" value={fiche.titre} onChange={(e) => changer("titre", e.target.value)} aria-label="Titre de la fiche" />
          </div>
          <div className="daikin-champs">
            <label>N° d'intervention<input value={fiche.numero || ""} onChange={(e) => changer("numero", e.target.value)} placeholder="Numéro Daikin" /></label>
            <label>Client
              <input list="daikin-clients" value={fiche.client} onChange={(e) => choisirClient(e.target.value)} placeholder="Nom du client" />
              <datalist id="daikin-clients">{clients.map((c) => <option key={c.id} value={libelleClient(c)} />)}</datalist>
            </label>
            <label>Adresse du site<input value={fiche.site} onChange={(e) => changer("site", e.target.value)} /></label>
            <label>Date<input type="date" value={frToIso(fiche.date)} onChange={(e) => changer("date", isoToFr(e.target.value))} /></label>
            <label>Unité extérieure (modèle)<input value={fiche.ueModele} onChange={(e) => changer("ueModele", e.target.value)} placeholder="Ex : ERGA06EAV3" /></label>
            <label>N° de série UE<input value={fiche.ueSerie} onChange={(e) => changer("ueSerie", e.target.value)} /></label>
            <label>Unité intérieure (modèle)<input value={fiche.uiModele} onChange={(e) => changer("uiModele", e.target.value)} placeholder="Ex : EHBH08E6V" /></label>
            <label>N° de série UI<input value={fiche.uiSerie} onChange={(e) => changer("uiSerie", e.target.value)} /></label>
            <label>Fluide<input list="daikin-fluides" value={fiche.fluide} onChange={(e) => changer("fluide", e.target.value)} placeholder="R32" />
              <datalist id="daikin-fluides">{Object.keys(FLUIDES).map((k) => <option key={k} value={k} />)}</datalist>
            </label>
          </div>

          {fiche.tables.map((t, i) => t.type === "fonctionnement" ? (
            <TableFonctionnement key={i} table={t} onChange={(nt) => changerTable(i, nt)}
              onRemove={() => setFiche((f) => ({ ...f, tables: f.tables.filter((_, j) => j !== i) }))} />
          ) : t.type === "aeraulique" ? (
            <TableAeraulique key={i} table={t} onChange={(nt) => changerTable(i, nt)}
              onRemove={() => setFiche((f) => ({ ...f, tables: f.tables.filter((_, j) => j !== i) }))} />
          ) : (
            <TemplateTableEditor key={i} template={t} libelleNom="Titre du tableau" libelleSuppr="Supprimer le tableau"
              onChange={(nt) => changerTable(i, nt)}
              onRemove={() => setFiche((f) => ({ ...f, tables: f.tables.filter((_, j) => j !== i) }))} />
          ))}
          <button type="button" className="btn-ghost daikin-ajout-tableau" onClick={() => setFiche((f) => ({ ...f, tables: [...f.tables, { nom: "", rows: [L("Mesure", "Valeur", "Unité"), L("", "", "")] }] }))}><Icon name="plus" size={16} /> Ajouter un tableau</button>
          <button type="button" className="btn-ghost daikin-ajout-tableau" onClick={() => setFiche((f) => ({ ...f, tables: [...f.tables, tableAerauliqueVide()] }))}><Icon name="plus" size={16} /> Ajouter un tableau aéraulique</button>
          <button type="button" className="btn-ghost daikin-ajout-tableau" onClick={() => setFiche((f) => ({ ...f, tables: [...f.tables, tableFonctionnementVide()] }))}><Icon name="plus" size={16} /> Ajouter un tableau de fonctionnement</button>

          <label className="block mt">Observations
            <textarea rows={3} value={fiche.observations} onChange={(e) => changer("observations", e.target.value)} />
          </label>
          <label className="check-inline mt">
            <input type="checkbox" checked={!!fiche.enTete} onChange={(e) => changer("enTete", e.target.checked)} />
            Mettre mon en-tête (logo et coordonnées) en haut du PDF
          </label>

          <div className="daikin-actions">
            <button type="button" className="btn-primary" onClick={() => setApercu(buildDaikinHtml(fiche, settings))}><Icon name="download" size={15} /> Aperçu / PDF</button>
            <button type="button" className="btn-ghost" onClick={enregistrer}>Enregistrer la fiche</button>
            <button type="button" className="btn-ghost" onClick={enregistrerModele}>Enregistrer comme modèle</button>
            {message && <span className="hint montant-ttc">{message}</span>}
          </div>
        </section>
      )}

      {apercu && <PdfPreviewModal html={apercu} onClose={() => setApercu(null)} />}
    </div>
  );
}

/* ---------- Rapports ---------- */
const normaliserRecherche = (t) => String(t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

// Tout le texte d'un rapport dans lequel on peut chercher, sans accents.
function texteRechercheRapport(r, clients) {
  const fiche = clients.find((c) => c.nom === r.client);
  const unitesTexte = (u) => normalizeUnits(u).flatMap((x) => [x.marque, x.modele, x.serie]);
  const machines = (r.machines || []).flatMap((m) => [m.type, m.date, ...unitesTexte(m.exterieur), ...unitesTexte(m.interieur)]);
  const sansBalises = (t) => String(t || "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ");
  return normaliserRecherche([
    r.client, fiche?.raisonSociale, fiche?.adresse, fiche?.tel,
    r.date, labelType(r.type), r.installation, r.adresseSite,
    sansBalises(r.intro), sansBalises(r.description), sansBalises(r.descriptionLibre),
    sansBalises(r.conclusion), sansBalises(r.remarques), r.pieces, r.montant,
    ...machines,
  ].filter(Boolean).join(" "));
}

function Rapports({ reports, clients, settings, showForm, setShowForm, reportType, setReportType, onAdd, onUpdate, onValidate, onDelete, onPrint, focusReport, reportPrefill, onPrefillConsomme, bouteilles, mouvementsFluide, onDemandePrix }) {
  const [filter, setFilter] = useState("tous");
  const [editingReport, setEditingReport] = useState(null);
  const [activePrefillClient, setActivePrefillClient] = useState(null);
  const [prefillTaskId, setPrefillTaskId] = useState(null);
  const [prefillAdresse, setPrefillAdresse] = useState("");
  const [formKey, setFormKey] = useState("new-0");
  // Un seul rapport ouvert à la fois : en ouvrir un referme le précédent.
  const [openReportId, setOpenReportId] = useState(null);
  // Recherche : tous les mots tapés doivent se retrouver dans le rapport
  // (client, date, adresse, matériel, description, conclusion, pièces…),
  // sans tenir compte des accents ni des majuscules.
  const [recherche, setRecherche] = useState("");
  const motsRecherche = normaliserRecherche(recherche).trim().split(/\s+/).filter(Boolean);
  const parType = filter === "tous" ? reports : reports.filter((r) => r.type === filter);
  const filtered = motsRecherche.length
    ? parType.filter((r) => {
        const texte = texteRechercheRapport(r, clients);
        return motsRecherche.every((m) => texte.includes(m));
      })
    : parType;

  const openNew = () => {
    setEditingReport(null);
    setActivePrefillClient(null);
    setPrefillTaskId(null);
    setPrefillAdresse("");
    setFormKey("new-" + Date.now());
    setShowForm(true);
  };
  const openEdit = (r) => { setEditingReport(r); setActivePrefillClient(null); setPrefillTaskId(null); setPrefillAdresse(""); setReportType(r.type); setShowForm(true); };
  const closeForm = () => { setShowForm(false); setEditingReport(null); setActivePrefillClient(null); setPrefillTaskId(null); setPrefillAdresse(""); };


  useEffect(() => {
    if (focusReport) {
      setFilter("tous");
      setShowForm(false);
      setOpenReportId(focusReport.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusReport]);

  // Une demande venue du planning ouvre le formulaire pré-rempli, puis elle est
  // effacée. Sans cet effacement, elle se rejouait à chaque retour sur l'onglet
  // et rouvrait un rapport vide qu'on n'avait pas demandé.
  useEffect(() => {
    if (!reportPrefill) return;
    setEditingReport(null);
    setActivePrefillClient(reportPrefill.client);
    setPrefillTaskId(reportPrefill.planningTaskId || null);
    setPrefillAdresse(reportPrefill.adresseSite || "");
    setFormKey("new-" + reportPrefill.token);
    setReportType(reportPrefill.reportType);
    setShowForm(true);
    if (onPrefillConsomme) onPrefillConsomme();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reportPrefill]);

  return (
    <div>
      <header className="page-head row-between">
        <div>
          <h1>Rapports d'intervention</h1>
          <p>Mises en service, entretiens et diagnostics / dépannages</p>
        </div>
        <button className="btn-primary" onClick={() => (showForm ? closeForm() : openNew())}>
          <Icon name="plus" size={16} /> Nouveau rapport
        </button>
      </header>

      <div className="filters">
        {[
          ["tous", "Tous"],
          ["mise_en_service", "Mise en service"],
          ["entretien", "Entretien"],
          ["diagnostic", "Diagnostic / dépannage"],
        ].map(([id, label]) => (
          <button key={id} className={"filter-btn" + (filter === id ? " active" : "")} onClick={() => setFilter(id)}>
            {label}
          </button>
        ))}
      </div>

      <div className="recherche-client recherche-rapports">
        <input
          type="search"
          value={recherche}
          onChange={(e) => setRecherche(e.target.value)}
          placeholder="Rechercher : client, ville, date, marque, n° de série, panne…"
        />
        {recherche && (
          <button type="button" className="icon-btn" onClick={() => setRecherche("")} title="Effacer la recherche">
            <Icon name="close" size={15} />
          </button>
        )}
      </div>
      {motsRecherche.length > 0 && (
        <p className="hint">{filtered.length} rapport{filtered.length > 1 ? "s" : ""} sur {parType.length}</p>
      )}

      <div className="report-list">
        {groupByMonthAndDay(filtered, "date").map((mg) => (
          <div key={mg.key} className="report-month-group">
            <h2 className="report-month-title">{mg.label}</h2>
            {mg.days.map((dg) => (
              <div key={dg.key} className="report-day-group">
                {dg.label && <h4 className="report-day-title">{dg.label}</h4>}
                {dg.items.map((r) => (
                  <ReportCard
                    key={r.id}
                    r={r}
                    clients={clients}
                    open={openReportId === r.id}
                    onToggle={() => {
                      if (openReportId !== r.id) closeForm();
                      setOpenReportId(openReportId === r.id ? null : r.id);
                    }}
                    onPrint={onPrint}
                    onEdit={openEdit}
                    onValidate={onValidate}
                    onDelete={onDelete}
                    focusReport={focusReport}
                    settings={settings}
                    onDemandePrix={onDemandePrix}
                  />
                ))}
              </div>
            ))}
          </div>
        ))}
        {filtered.length === 0 && <p className="empty">{motsRecherche.length ? "Aucun rapport ne correspond à cette recherche." : "Aucun rapport pour ce filtre."}</p>}
      </div>

      {showForm && (
        <Fenetre
          formulaire
          titre={editingReport ? `Modifier le rapport — ${nomAffiche(editingReport.client, clients)}` : "Nouveau rapport"}
          sousTitre={editingReport ? [labelType(editingReport.type), editingReport.date].filter(Boolean).join(" · ") : ""}
          onClose={closeForm}
        >
          <ReportForm
            key={editingReport ? editingReport.id : formKey}
            clients={clients}
            settings={settings}
            reportType={reportType}
            setReportType={setReportType}
            editingReport={editingReport}
            prefillClient={!editingReport ? activePrefillClient : undefined}
            prefillPlanningTaskId={!editingReport ? prefillTaskId : undefined}
            prefillAdresseSite={!editingReport ? prefillAdresse : undefined}
            onCancel={closeForm}
            onSubmit={(r) => {
              editingReport ? onUpdate(r) : onAdd(r);
              closeForm();
              // Retour en haut de la page une fois le rapport enregistré.
              requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: "smooth" }));
            }}
            onPreview={onPrint}
            bouteilles={bouteilles}
            mouvementsFluide={mouvementsFluide}
          />
        </Fenetre>
      )}
    </div>
  );
}

function ReportCard({ r, clients, open, onToggle, onPrint, onEdit, onValidate, onDelete, focusReport, settings, onDemandePrix }) {
  const [viewTab, setViewTab] = useState("details");
  const cardRef = useRef(null);

  useEffect(() => {
    if (focusReport && focusReport.id === r.id) {
      cardRef.current && cardRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusReport]);

  return (
    <div className={"card report-card" + (r.valide ? " report-card-valide" : "")} ref={cardRef}>
      <div className="report-card-head" onClick={onToggle}>
        <span className={"pill " + typePillClass(r.type)}>{shortType(r.type)}</span>
        <div className="report-card-title">
          {settings?.technicien?.nom && <div className="report-tech">Technicien : {settings.technicien.nom}</div>}
          <div className="row-title">{nomAffiche(r.client, clients)}</div>
          <div className="row-sub">{r.installation} · {r.date}</div>
        </div>
        {r.valide && <span className="pill pill-ok"><Icon name="check" size={13} /> Validé</span>}
        {r.onedrive?.chemin && r.onedrive.signature === empreinteRapport(r) && (
          <span className="pill pill-onedrive" title={`Rangé dans OneDrive : ${r.onedrive.chemin}`}><Icon name="folder" size={13} /> OneDrive</span>
        )}
        {r.onedrive?.erreur && !(r.onedrive.chemin && r.onedrive.signature === empreinteRapport(r)) && (
          <span className="pill pill-alert" title={r.onedrive.erreur}><Icon name="alert" size={13} /> OneDrive</span>
        )}
        <span className="chevron"><Icon name="chevronRight" size={18} /></span>
      </div>
      {open && (
        <Fenetre
          titre={`${labelType(r.type)} — ${nomAffiche(r.client, clients)}`}
          sousTitre={[r.installation, r.date].filter(Boolean).join(" · ")}
          onClose={onToggle}
          actions={
          <div className="report-card-actions">
            <button
              className={r.valide ? "btn-ghost small" : "btn-primary small"}
              onClick={(e) => { e.stopPropagation(); onValidate(r); }}
              title={r.planningTaskId ? "Marque aussi la tâche de planning comme effectuée" : "Marque ce rapport comme validé"}
            >
              <Icon name="check" size={14} /> {r.valide ? "Annuler la validation" : "Valider"}
            </button>
            <button className="btn-ghost small" onClick={(e) => { e.stopPropagation(); onToggle(); onEdit(r); }}>
              <Icon name="edit" size={14} /> Modifier
            </button>
            <button className="btn-ghost small" onClick={(e) => { e.stopPropagation(); onPrint(r); }}>
              <Icon name="download" size={14} /> Enregistrer en PDF
            </button>
            {onDemandePrix && String(r.devisAEffectuer || "").trim() && (
              <button className="btn-ghost small" onClick={(e) => { e.stopPropagation(); onToggle(); onDemandePrix(r); }} title="L'assistant prépare le mail à partir de « Devis à effectuer » et de la machine du rapport">
                <Icon name="mail" size={14} /> Demande de prix
              </button>
            )}
            <DeleteButton onConfirm={() => onDelete(r)} />
          </div>
          }
        >
        <div className="report-card-body">

          <div className="report-view-tabs" onClick={(e) => e.stopPropagation()}>
            <button className={"report-view-tab" + (viewTab === "details" ? " active" : "")} onClick={() => setViewTab("details")}>
              Détails
            </button>
            <button className={"report-view-tab" + (viewTab === "pdf" ? " active" : "")} onClick={() => setViewTab("pdf")}>
              <Icon name="report" size={13} /> Aperçu PDF
            </button>
          </div>

          {viewTab === "pdf" ? (
            <ApercuPdfRapport r={r} settings={settings} clients={clients} />
          ) : (
            <>
              {r.type === "mise_en_service" && (
            <>
              {r.intro && <div className="remarque description-view"><strong>Objet</strong><HtmlAvecPhotos className="rte-render" html={r.intro} photos={r.photosTexte} /></div>}
              {r.machines && r.machines.length > 0 && (
                <>
                  <div className="section-title">Matériel installé</div>
                  {r.machines.map((m, i) => <MachineBlock key={i} machine={m} />)}
                </>
              )}
              <ChecklistsView checklists={normalizeChecklists(r)} tables={r.tables} />
              {r.descriptionLibre && <div className="remarque description-view"><strong>Description</strong><HtmlAvecPhotos className="rte-render" html={r.descriptionLibre} photos={r.photosTexte} /></div>}
              {htmlOuVide(r.conclusion) && (
                <>
                  <div className="section-title">Conclusion</div>
                  <HtmlAvecPhotos className="remarque texte-libre rte-render" html={texteEnHtml(r.conclusion)} photos={r.photosTexte} />
                </>
              )}
              {htmlOuVide(r.remarques) && (
                <>
                  <div className="section-title">Remarques</div>
                  <HtmlAvecPhotos className="remarque texte-libre rte-render" html={texteEnHtml(r.remarques)} photos={r.photosTexte} />
                </>
              )}
              <DevisNote text={r.devisAEffectuer} />
            </>
          )}
          {r.type === "entretien" && (
            <>
              {r.intro && <div className="remarque description-view"><strong>Objet</strong><HtmlAvecPhotos className="rte-render" html={r.intro} photos={r.photosTexte} /></div>}
              {r.machines && r.machines.length > 0 && (
                <>
                  <div className="section-title">Matériel installé</div>
                  {r.machines.map((m, i) => <MachineBlock key={i} machine={m} />)}
                </>
              )}
              <ChecklistsView checklists={normalizeChecklists(r)} tables={r.tables} />
              {r.descriptionLibre && <div className="remarque description-view"><strong>Description</strong><HtmlAvecPhotos className="rte-render" html={r.descriptionLibre} photos={r.photosTexte} /></div>}
              {htmlOuVide(r.conclusion) && (
                <>
                  <div className="section-title">Conclusion</div>
                  <HtmlAvecPhotos className="remarque texte-libre rte-render" html={texteEnHtml(r.conclusion)} photos={r.photosTexte} />
                </>
              )}
              {htmlOuVide(r.remarques) && (
                <>
                  <div className="section-title">Remarques</div>
                  <HtmlAvecPhotos className="remarque texte-libre rte-render" html={texteEnHtml(r.remarques)} photos={r.photosTexte} />
                </>
              )}
              <DevisNote text={r.devisAEffectuer} />
            </>
          )}
          {r.type === "diagnostic" && (
            <>
              {r.intro && <div className="remarque description-view"><strong>Objet</strong><HtmlAvecPhotos className="rte-render" html={r.intro} photos={r.photosTexte} /></div>}
              {r.machines && r.machines.length > 0 && (
                <>
                  <div className="section-title">Matériel installé</div>
                  {r.machines.map((m, i) => <MachineBlock key={i} machine={m} />)}
                </>
              )}
              <ChecklistsView checklists={normalizeChecklists(r)} tables={r.tables} />
              {r.description && <div className="remarque description-view"><strong>Description</strong><HtmlAvecPhotos className="rte-render" html={r.description} photos={r.photosTexte} /></div>}
              {htmlOuVide(r.conclusion) && (
                <>
                  <div className="section-title">Conclusion</div>
                  <HtmlAvecPhotos className="remarque texte-libre rte-render" html={texteEnHtml(r.conclusion)} photos={r.photosTexte} />
                </>
              )}
              {htmlOuVide(r.remarques) && (
                <>
                  <div className="section-title">Remarques</div>
                  <HtmlAvecPhotos className="remarque texte-libre rte-render" html={texteEnHtml(r.remarques)} photos={r.photosTexte} />
                </>
              )}
              {r.pieces && <p><strong>Pièces utilisées :</strong> {r.pieces}</p>}
              <p><strong>Facturable :</strong> {r.facturable ? "Oui" : "Non"}</p>
              <DevisNote text={r.devisAEffectuer} />
            </>
          )}
          {r.photos && r.photos.length > 0 && (
            <div className="photo-strip">
              {r.photos.map((src, i) => <ImageStockee key={i} src={src} alt="photo intervention" />)}
            </div>
          )}
          {(r.signatureTech || r.signatureClient || r.clientAbsent) && (
            <div className="signatures-view">
              <div className="sig-col">
                <div className="sig-title">Signature technicien</div>
                {r.signatureTech ? <img src={r.signatureTech} className="sig-img" alt="Signature technicien" /> : <div className="sig-empty">Non signée</div>}
              </div>
              <div className="sig-col">
                <div className="sig-title">Signature client</div>
                {r.clientAbsent ? <div className="sig-absent">CLIENT ABSENT</div> : r.signatureClient ? <img src={r.signatureClient} className="sig-img" alt="Signature client" /> : <div className="sig-empty">Non signée</div>}
              </div>
            </div>
          )}
            </>
          )}
        </div>
        </Fenetre>
      )}
    </div>
  );
}

function DevisNote({ text }) {
  if (!text) return null;
  return (
    <div className="devis-note">
      <Icon name="quote" size={14} />
      <div><strong>Devis à effectuer</strong><div>{text}</div></div>
    </div>
  );
}

function ChecklistItemView({ it, sansStatut, sansDetail }) {
  return (
    <div className={"cl-row" + (sansStatut ? " sans-statut" : it.checked ? " ok" : " ko")}>
      {sansStatut ? <span className="cl-puce" /> : <span className="check-dot">{it.checked && <Icon name="check" size={12} />}</span>}
      <div>
        <div className="cl-label">{it.label}</div>
        {it.detail && !sansDetail && <div className="cl-detail">{it.detail}</div>}
      </div>
    </div>
  );
}

function ChecklistView({ items }) {
  if (!items || items.length === 0) return null;
  return (
    <div className="checklist-view">
      {items.map((it) => <ChecklistItemView key={it.id} it={it} />)}
    </div>
  );
}

/* Un rapport peut contenir plusieurs checklists successives, chacune avec son
   propre titre. Les rapports plus anciens n'en avaient qu'une seule, stockée
   dans "checklist" : cette fonction rend les deux formats interchangeables et
   garantit que les anciens rapports restent lisibles. */
function normalizeChecklists(report) {
  if (Array.isArray(report?.checklists)) return report.checklists;
  if (Array.isArray(report?.checklist)) return [{ id: "cl-legacy", nom: "", items: report.checklist }];
  return [];
}

/* Liste à plat de tous les points de contrôle, toutes checklists confondues —
   utilisée pour ancrer les tableaux, dont la position se réfère à l'id d'une
   ligne quelle que soit la checklist à laquelle elle appartient. */
function allChecklistItems(checklists) {
  return (checklists || []).reduce((acc, cl) => acc.concat(cl.items || []), []);
}

/* Affichage (rapport) de l'ensemble des checklists, avec les tableaux ancrés au bon endroit */
function ChecklistsView({ checklists, tables }) {
  const flatItems = allChecklistItems(checklists);
  return (
    <div className="checklist-view">
      {tablesAt(tables, flatItems, "__start__")}
      {checklists.map((cl) => (
        <React.Fragment key={cl.id}>
          {cl.nom && <div className="checklist-group-title">{cl.nom}</div>}
          {(cl.items || []).map((it) => (
            <React.Fragment key={it.id}>
              <ChecklistItemView it={it} sansStatut={cl.sansStatut} sansDetail={cl.sansDetail} />
              {tablesAt(tables, flatItems, it.id)}
            </React.Fragment>
          ))}
        </React.Fragment>
      ))}
      {tablesAt(tables, flatItems, "__end__")}
    </div>
  );
}

/* Rend les tableaux ancrés à un point donné (id de ligne de checklist, "__start__" ou "__end__") */
function tablesAt(tables, checklist, anchor) {
  const validIds = new Set((checklist || []).map((it) => it.id));
  const resolve = (t) => {
    const a = t.afterItemId || "__end__";
    if (a === "__start__" || a === "__end__") return a;
    return validIds.has(a) ? a : "__end__";
  };
  return (tables || [])
    .filter((t) => resolve(t) === anchor)
    .map((t) => (
      <div key={t.id} className="mini-table-block">
        {t.nom && <div className="mini-table-title">{t.nom}</div>}
        <table className="mini-table">
          <tbody>
            {t.rows.map((row, ri) => (
              <tr key={ri}>{row.map((cell, ci) => <td key={ci}>{cell}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
    ));
}

/* ---------- Section « Checklists » du formulaire : plusieurs checklists à la
   suite, chacune avec son titre, sur le même principe que les tableaux ---------- */
function ChecklistsSection({ checklists, setChecklists, settings, reportType }) {
  // Un dépannage peut porter sur n'importe quel type d'installation : on y
  // propose donc tous les modèles de checklist, y compris ceux créés pour les
  // mises en service et les entretiens.
  const tousLesModeles = settings.checklists || [];
  const modeles = reportType === "diagnostic" ? tousLesModeles : tousLesModeles.filter((t) => t.type === reportType);
  const afficherLeType = reportType === "diagnostic";

  // On fournit à chaque ChecklistEditor un setter qui ne touche qu'à ses
  // propres lignes, pour pouvoir réutiliser l'éditeur existant tel quel.
  const setItemsFor = (clId) => (updater) => {
    setChecklists((list) =>
      list.map((cl) => (cl.id === clId ? { ...cl, items: typeof updater === "function" ? updater(cl.items || []) : updater } : cl))
    );
  };

  const updateNom = (clId, nom) => setChecklists((list) => list.map((cl) => (cl.id === clId ? { ...cl, nom } : cl)));
  // Colonnes facultatives d'une checklist : « Fait / Non fait » et « Détail ».
  const basculerColonne = (clId, cle) => setChecklists((list) => list.map((cl) => (cl.id === clId ? { ...cl, [cle]: !cl[cle] } : cl)));
  const removeChecklist = (clId) => setChecklists((list) => list.filter((cl) => cl.id !== clId));
  // Échange une checklist avec sa voisine (sens -1 : monter, +1 : descendre).
  // Les tableaux placés « après » une de ses lignes la suivent.
  const deplacer = (idx, sens) => setChecklists((list) => {
    const cible = idx + sens;
    if (cible < 0 || cible >= list.length) return list;
    const suivant = [...list];
    [suivant[idx], suivant[cible]] = [suivant[cible], suivant[idx]];
    return suivant;
  });

  const uid = () => Date.now() + "_" + Math.random().toString(16).slice(2, 8);

  const addEmpty = () => {
    const stamp = uid();
    setChecklists((list) => [...list, { id: "cl" + stamp, nom: "", items: [{ id: "chk" + stamp, label: "", checked: true, detail: "" }] }]);
  };

  const insertTemplate = (templateId) => {
    const tpl = modeles.find((t) => t.id === templateId);
    if (!tpl) return;
    const stamp = uid();
    setChecklists((list) => [
      ...list,
      {
        id: "cl" + stamp,
        nom: tpl.nom || "",
        ...(tpl.sansStatut ? { sansStatut: true } : {}),
        ...(tpl.sansDetail ? { sansDetail: true } : {}),
        items: (tpl.items || [])
          .filter((it) => it.label.trim())
          .map((it, i) => ({ id: "ck" + stamp + "_" + i, label: it.label, checked: true, detail: "" })),
      },
    ]);
  };

  return (
    <div className="block">
      <label className="block">Checklists</label>
      {checklists.map((cl, idx) => (
        <div key={cl.id} className="checklist-block">
          {checklists.length > 1 && (
            <div className="table-ordre">
              <span className="hint">Checklist {idx + 1}/{checklists.length}</span>
              <span className="table-ordre-boutons">
                <button type="button" className="btn-ghost small" onClick={() => deplacer(idx, -1)} disabled={idx === 0} title="Échanger avec la checklist du dessus">
                  <Icon name="chevronUp" size={14} /> Monter
                </button>
                <button type="button" className="btn-ghost small" onClick={() => deplacer(idx, 1)} disabled={idx === checklists.length - 1} title="Échanger avec la checklist du dessous">
                  <Icon name="chevronDown" size={14} /> Descendre
                </button>
              </span>
            </div>
          )}
          <div className="checklist-block-head">
            <input
              className="checklist-block-title"
              value={cl.nom || ""}
              onChange={(e) => updateNom(cl.id, e.target.value)}
              placeholder={`Titre de la checklist ${idx + 1} (facultatif)`}
            />
            <button type="button" className="icon-btn" onClick={() => removeChecklist(cl.id)} title="Supprimer cette checklist">
              <Icon name="trash" size={15} />
            </button>
          </div>
          <ColonnesChecklist valeur={cl} onBasculer={(cle) => basculerColonne(cl.id, cle)} />
          <ChecklistEditor items={cl.items || []} setItems={setItemsFor(cl.id)} sansStatut={cl.sansStatut} sansDetail={cl.sansDetail} />
          <div className="table-actions">
            <button type="button" className="btn-ghost small" onClick={() => removeChecklist(cl.id)}>
              Supprimer la checklist
            </button>
          </div>
        </div>
      ))}
      {checklists.length === 0 && <p className="empty">Aucune checklist dans ce rapport.</p>}
      <div className="table-insert-row">
        <button type="button" className="btn-ghost small" onClick={addEmpty}>
          <Icon name="plus" size={14} /> Ajouter une checklist
        </button>
        {modeles.length > 0 && (
          <select
            className="table-template-select"
            value=""
            onChange={(e) => { if (e.target.value) insertTemplate(e.target.value); }}
          >
            <option value="">Insérer un modèle de checklist...</option>
            {modeles.map((t) => (
              <option key={t.id} value={t.id}>
                {(t.nom || "Modèle sans nom") + (afficherLeType && t.type !== reportType ? ` (${labelType(t.type)})` : "")}
              </option>
            ))}
          </select>
        )}
      </div>
    </div>
  );
}

/* Colonnes d'une checklist : l'intitulé est toujours là ; « Fait / Non fait »
   et « Détail » peuvent être retirées (elles disparaissent aussi du PDF). */
function ColonnesChecklist({ valeur, onBasculer }) {
  return (
    <div className="cl-colonnes">
      <span className="hint">Colonnes :</span>
      <span className="cl-colonne fixe">Intitulé</span>
      {[["sansStatut", "Fait / Non fait"], ["sansDetail", "Détail"]].map(([cle, libelle]) => (
        <button key={cle} type="button" className={"cl-colonne" + (valeur[cle] ? " retiree" : "")} onClick={() => onBasculer(cle)} title={valeur[cle] ? `Remettre la colonne « ${libelle} »` : `Supprimer la colonne « ${libelle} »`}>
          {libelle} {valeur[cle] ? <Icon name="plus" size={11} /> : <Icon name="close" size={11} />}
        </button>
      ))}
    </div>
  );
}

/* ---------- Éditeur de checklist (formulaire) ---------- */
function ChecklistEditor({ items, setItems, sansStatut, sansDetail }) {
  const updateItem = (id, patch) => setItems((list) => list.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  const addItem = () => setItems((list) => [...list, { id: "chk" + Date.now(), label: "", checked: true, detail: "" }]);
  const removeItem = (id) => setItems((list) => list.filter((it) => it.id !== id));

  return (
    <div>
      <div className="checklist-edit">
        {items.map((it) => (
          <div key={it.id} className={"checklist-row" + (sansStatut ? " sans-statut" : "")}>
            {!sansStatut && (
              <select
                className="checklist-status-select"
                value={it.checked ? "fait" : "non_fait"}
                onChange={(e) => updateItem(it.id, { checked: e.target.value === "fait" })}
              >
                <option value="fait">Fait</option>
                <option value="non_fait">Non fait</option>
              </select>
            )}
            <div className={"checklist-inputs" + (sansDetail ? " une-colonne" : "")}>
              <textarea className="checklist-label-input" rows={2} value={it.label} onChange={(e) => updateItem(it.id, { label: e.target.value })} placeholder="Intitulé du contrôle" />
              {!sansDetail && <textarea rows={2} value={it.detail} onChange={(e) => updateItem(it.id, { detail: e.target.value })} placeholder="Détail (facultatif) — cliquez-glissez le coin pour agrandir" />}
            </div>
            <button type="button" className="icon-btn" onClick={() => removeItem(it.id)}><Icon name="trash" size={15} /></button>
          </div>
        ))}
      </div>
      <button type="button" className="btn-ghost small" onClick={addItem}><Icon name="plus" size={14} /> Ajouter un point de contrôle</button>
    </div>
  );
}

/* ---------- Éditeur de tableau libre ---------- */
function TableEditor({ table, checklist, onChange, onRemove, numero, onMonter, onDescendre }) {
  const updateCell = (r, c, val) => {
    const rows = table.rows.map((row, ri) => (ri === r ? row.map((cell, ci) => (ci === c ? val : cell)) : row));
    onChange({ ...table, rows });
  };
  const addRow = () => {
    const cols = table.rows[0]?.length || 2;
    onChange({ ...table, rows: [...table.rows, Array(cols).fill("")] });
  };
  const addCol = () => onChange({ ...table, rows: table.rows.map((row) => [...row, ""]) });
  const removeRow = (r) => onChange({ ...table, rows: table.rows.filter((_, ri) => ri !== r) });
  const removeCol = (c) => { if (confirmerRetraitColonne(table.rows, c)) onChange({ ...table, rows: retirerColonne(table.rows, c) }); };

  return (
    <div className="table-editor">
      {(onMonter || onDescendre) && (
        <div className="table-ordre">
          <span className="hint">Tableau {numero}</span>
          <span className="table-ordre-boutons">
            <button type="button" className="btn-ghost small" onClick={onMonter || undefined} disabled={!onMonter} title="Échanger avec le tableau du dessus">
              <Icon name="chevronUp" size={14} /> Monter
            </button>
            <button type="button" className="btn-ghost small" onClick={onDescendre || undefined} disabled={!onDescendre} title="Échanger avec le tableau du dessous">
              <Icon name="chevronDown" size={14} /> Descendre
            </button>
          </span>
        </div>
      )}
      <label className="table-position">
        Titre du tableau (facultatif)
        <input value={table.nom || ""} onChange={(e) => onChange({ ...table, nom: e.target.value })} placeholder="Ex : Relevés électriques" />
      </label>
      {checklist && checklist.length > 0 && (
        <label className="table-position">
          Position du tableau
          <select value={table.afterItemId || "__end__"} onChange={(e) => onChange({ ...table, afterItemId: e.target.value })}>
            <option value="__start__">Avant la checklist</option>
            {checklist.map((it) => (
              <option key={it.id} value={it.id}>Après : {it.label ? it.label : "(ligne sans intitulé)"}</option>
            ))}
            <option value="__end__">Après la checklist (fin)</option>
          </select>
        </label>
      )}
      <table className="editable-table">
        <tbody>
          <LigneSupprColonnes rows={table.rows} onRetirer={removeCol} />
          {table.rows.map((row, ri) => (
            <tr key={ri}>
              {row.map((cell, ci) => (
                <td key={ci}><input value={cell} onChange={(e) => updateCell(ri, ci, e.target.value)} /></td>
              ))}
              <td className="table-row-actions">
                <button type="button" className="icon-btn" onClick={() => removeRow(ri)}><Icon name="trash" size={13} /></button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="table-actions">
        <button type="button" className="btn-ghost small" onClick={addRow}>+ Ligne</button>
        <button type="button" className="btn-ghost small" onClick={addCol}>+ Colonne</button>
        <MenuSupprColonne rows={table.rows} onRetirer={removeCol} />
        <button type="button" className="btn-ghost small" onClick={onRemove}>Supprimer le tableau</button>
      </div>
    </div>
  );
}

function DescriptionSection({ descRef, initialValue, show, setShow }) {
  if (!show) {
    return (
      <button type="button" className="btn-ghost small mt" onClick={() => { descRef.current = ""; setShow(true); }}>
        <Icon name="plus" size={14} /> Ajouter une description
      </button>
    );
  }
  return (
    <div className="block mt field-block">
      <div className="field-caption">Description</div>
      <RichTextEditor initialValue={initialValue || ""} onChange={(html) => { descRef.current = html; }} minHeight={160} />
      <button type="button" className="btn-ghost small mt" onClick={() => { descRef.current = ""; setShow(false); }}>
        <Icon name="trash" size={13} /> Retirer la description
      </button>
    </div>
  );
}

function ChecklistTemplateEditor({ template, onChange, onRemove }) {
  const updateItem = (i, label) => {
    const items = template.items.map((it, idx) => (idx === i ? { ...it, label } : it));
    onChange({ ...template, items });
  };
  const addItem = () => onChange({ ...template, items: [...template.items, { label: "" }] });
  const removeItem = (i) => onChange({ ...template, items: template.items.filter((_, idx) => idx !== i) });

  return (
    <div className="table-editor">
      <div className="form-grid">
        <label>Nom du modèle
          <input value={template.nom} onChange={(e) => onChange({ ...template, nom: e.target.value })} placeholder="Ex : Entretien PAC air/eau" />
        </label>
        <label>Type de rapport
          <select value={template.type || "entretien"} onChange={(e) => onChange({ ...template, type: e.target.value })}>
            <option value="mise_en_service">Mise en service</option>
            <option value="entretien">Entretien</option>
            <option value="diagnostic">Diagnostic / dépannage</option>
          </select>
        </label>
      </div>
      <ColonnesChecklist valeur={template} onBasculer={(cle) => onChange({ ...template, [cle]: !template[cle] })} />
      {template.items.map((it, i) => (
        <div key={i} className="checklist-tpl-row">
          <input value={it.label} onChange={(e) => updateItem(i, e.target.value)} placeholder="Intitulé du point de contrôle" />
          <button type="button" className="icon-btn" onClick={() => removeItem(i)} title="Retirer ce point">
            <Icon name="trash" size={13} />
          </button>
        </div>
      ))}
      <div className="table-actions">
        <button type="button" className="btn-ghost small" onClick={addItem}>+ Point de contrôle</button>
        <button type="button" className="btn-ghost small" onClick={onRemove}>Supprimer le modèle</button>
      </div>
    </div>
  );
}


function TablesSection({ tables, checklist, settings, updateTable, removeTable, echangerTables, addTable, insertTemplateTable }) {
  // Tableaux affichés dans l'ordre où ils apparaîtront dans le rapport :
  // « Monter » et « Descendre » font alors exactement ce qu'on voit.
  const rangLigne = new Map((checklist || []).map((it, i) => [it.id, i]));
  const rang = (t) => {
    const a = t.afterItemId || "__end__";
    if (a === "__start__") return -1;
    return rangLigne.has(a) ? rangLigne.get(a) : Number.MAX_SAFE_INTEGER;
  };
  const ordre = tables.map((t, i) => ({ t, i })).sort((x, y) => rang(x.t) - rang(y.t) || x.i - y.i).map((x) => x.t);
  return (
    <div className="block mt">
      <label className="block">Tableaux</label>
      {ordre.map((t, i) => (
        <TableEditor
          key={t.id}
          table={t}
          checklist={checklist}
          numero={ordre.length > 1 ? `${i + 1}/${ordre.length}` : ""}
          onMonter={i > 0 && echangerTables ? () => echangerTables(t.id, ordre[i - 1].id) : null}
          onDescendre={i < ordre.length - 1 && echangerTables ? () => echangerTables(t.id, ordre[i + 1].id) : null}
          onChange={(next) => updateTable(t.id, next)}
          onRemove={() => removeTable(t.id)}
        />
      ))}
      <div className="table-insert-row">
        <button type="button" className="btn-ghost small" onClick={addTable}><Icon name="plus" size={14} /> Ajouter un tableau vide</button>
        {(settings.tableaux || []).length > 0 && (
          <select
            className="table-template-select"
            value=""
            onChange={(e) => { if (e.target.value) insertTemplateTable(e.target.value); }}
          >
            <option value="">Insérer un modèle de tableau...</option>
            {settings.tableaux.map((t) => (
              <option key={t.id} value={t.id}>{t.nom || "Modèle sans nom"}</option>
            ))}
          </select>
        )}
      </div>
    </div>
  );
}

/* ---------- Éditeur de texte enrichi (gras / italique / souligné) ---------- */
/* Met la ligne du curseur en liste à puces, sans passer par la commande du
   navigateur : sur iPad/iPhone (Safari), celle-ci laissait le curseur sous la
   puce, et ce qu'on tapait partait à la ligne. Ici la ligne devient
   <ul><li>…</li></ul> et le curseur est placé DANS la puce.
   Renvoie false quand la commande du navigateur doit faire le travail
   (curseur déjà dans une liste : retirer la puce ; sélection sur plusieurs
   lignes). */
function mettreEnPuce(zone) {
  const sel = window.getSelection();
  if (!zone || !sel || !sel.rangeCount) return false;
  const vivante = sel.getRangeAt(0);
  if (!zone.contains(vivante.startContainer)) return false;
  // Copie figée : la plage de la sélection bouge quand on déplace les nœuds.
  const r = { startContainer: vivante.startContainer, startOffset: vivante.startOffset, endContainer: vivante.endContainer, endOffset: vivante.endOffset, collapsed: vivante.collapsed };
  const n = r.startContainer;
  for (let x = n; x && x !== zone; x = x.parentNode) if (x.nodeName === "LI" || x.nodeName === "UL" || x.nodeName === "OL") return false;
  const estBloc = (x) => x && x.nodeType === 1 && /^(DIV|P|H[1-6]|BLOCKQUOTE)$/.test(x.nodeName);
  let bloc = null;
  for (let x = n.nodeType === 1 ? n : n.parentNode; x && x !== zone; x = x.parentNode) if (estBloc(x)) { bloc = x; break; }
  if (!r.collapsed) {
    // Sélection : seulement si elle reste sur la même ligne.
    let blocFin = null;
    for (let x = r.endContainer.nodeType === 1 ? r.endContainer : r.endContainer.parentNode; x && x !== zone; x = x.parentNode) if (estBloc(x)) { blocFin = x; break; }
    if (blocFin !== bloc || !bloc) return false;
  }
  const ul = document.createElement("ul");
  const li = document.createElement("li");
  ul.appendChild(li);
  if (bloc) {
    // La ligne est un bloc (<div>…</div>) : son contenu passe dans la puce.
    if (bloc.querySelector("div, p, ul, ol, table")) return false;
    while (bloc.firstChild) li.appendChild(bloc.firstChild);
    bloc.parentNode.replaceChild(ul, bloc);
  } else {
    // La ligne est au premier niveau : les nœuds entre deux <br>.
    const enfants = Array.from(zone.childNodes);
    let pos; // index de l'enfant où est le curseur (ou juste après lui)
    if (n === zone) pos = r.startOffset;
    else { let e = n; while (e.parentNode !== zone) e = e.parentNode; pos = enfants.indexOf(e); }
    let debut = 0;
    for (let i = (n === zone ? pos : pos) - 1; i >= 0; i--) { if (enfants[i].nodeName === "BR" || estBloc(enfants[i]) || /^(UL|OL|TABLE)$/.test(enfants[i].nodeName)) { debut = i + 1; break; } }
    let fin = enfants.length; // exclu
    let brFin = null;
    for (let i = n === zone ? pos : pos; i < enfants.length; i++) {
      const e = enfants[i];
      if (e.nodeName === "BR") { fin = i; brFin = e; break; }
      if (estBloc(e) || /^(UL|OL|TABLE)$/.test(e.nodeName)) { fin = i; break; }
    }
    const reference = enfants[fin] || null;
    for (let i = debut; i < fin; i++) li.appendChild(enfants[i]);
    zone.insertBefore(ul, reference);
    if (brFin) brFin.remove(); // la liste passe déjà à la ligne
    // Le <br> qui terminait la ligne d'avant ferait une ligne vide en trop.
    const avant = ul.previousSibling;
    if (avant && avant.nodeName === "BR" && avant.previousSibling && avant.previousSibling.nodeName !== "BR") avant.remove();
  }
  // Ligne vide : une puce vide prête à recevoir le texte.
  const vide = !li.textContent.replace(/\u200b/g, "").trim() && !li.querySelector("img");
  if (vide) { li.innerHTML = ""; li.appendChild(document.createElement("br")); }
  // Curseur dans la puce : à sa place d'avant s'il y était, sinon à la fin.
  const plage = document.createRange();
  if (!vide && li.contains(r.startContainer) && r.startContainer !== li) {
    plage.setStart(r.startContainer, Math.min(r.startOffset, r.startContainer.nodeType === 3 ? r.startContainer.length : r.startContainer.childNodes.length));
    if (!r.collapsed && li.contains(r.endContainer)) plage.setEnd(r.endContainer, r.endOffset);
  } else if (vide) {
    plage.setStart(li, 0);
  } else {
    plage.selectNodeContents(li);
    plage.collapse(false);
    const dernier = li.lastChild;
    if (dernier && dernier.nodeName === "BR") plage.setStartBefore(dernier);
  }
  sel.removeAllRanges();
  sel.addRange(plage);
  return true;
}

function RichTextEditor({ initialValue, onChange, minHeight, photos, onPhoto }) {
  const ref = useRef(null);
  // Photos placées dans le texte : affichées dès l'ouverture.
  const photosRef = useRef(photos);
  photosRef.current = photos;
  useEffect(() => { remplirPhotosTexte(ref.current, photosRef.current, false); }, []);
  // Endroit du curseur, gardé pendant que l'iPad ouvre l'appareil photo.
  const plageRef = useRef(null);
  const photoRef = useRef(null);
  const [photoEnCours, setPhotoEnCours] = useState(false);
  const memoriserCurseur = () => {
    const sel = window.getSelection();
    if (sel && sel.rangeCount && ref.current && ref.current.contains(sel.getRangeAt(0).commonAncestorContainer)) plageRef.current = sel.getRangeAt(0).cloneRange();
  };
  const ajouterPhoto = async (e) => {
    const fichiers = Array.from(e.target.files || []);
    e.target.value = "";
    if (!fichiers.length || !ref.current) return;
    setPhotoEnCours(true);
    let html = "";
    for (const fichier of fichiers) {
      try {
        const image = await preparerImage(fichier);
        const cle = nouvelleClePhoto();
        onPhoto(cle, image);
        html += `<img class="photo-texte" data-photo="${cle}" src="${image}" alt="Photo"><br>`;
      } catch (_e) { /* photo illisible : ignorée */ }
    }
    setPhotoEnCours(false);
    if (!html) return;
    const zone = ref.current;
    zone.focus();
    const sel = window.getSelection();
    let plage = plageRef.current;
    if (!plage || !zone.contains(plage.commonAncestorContainer)) {
      plage = document.createRange();
      plage.selectNodeContents(zone);
      plage.collapse(false);
    }
    sel.removeAllRanges();
    sel.addRange(plage);
    if (!document.execCommand("insertHTML", false, html)) {
      // Repli : à la fin du texte.
      zone.insertAdjacentHTML("beforeend", html);
    }
    plageRef.current = null;
    handleInput();
  };
  const [active, setActive] = useState({ bold: false, italic: false, underline: false, list: false });

  const updateActiveState = () => {
    setActive({
      bold: document.queryCommandState("bold"),
      italic: document.queryCommandState("italic"),
      underline: document.queryCommandState("underline"),
      list: document.queryCommandState("insertUnorderedList"),
    });
  };

  // Dernière position du curseur dans le texte. Sur iPad/iPhone, toucher un
  // bouton de la barre (gras, puce…) fait perdre le curseur au texte : la
  // commande s'appliquait puis le curseur repartait à la fin, sur une
  // nouvelle ligne (on écrivait sous la puce au lieu d'à côté).
  const derniereSelection = useRef(null);
  useEffect(() => {
    const suivre = () => {
      const sel = window.getSelection();
      if (sel && sel.rangeCount && ref.current && ref.current.contains(sel.getRangeAt(0).commonAncestorContainer)) {
        derniereSelection.current = sel.getRangeAt(0).cloneRange();
      }
    };
    document.addEventListener("selectionchange", suivre);
    return () => document.removeEventListener("selectionchange", suivre);
  }, []);
  const remettreCurseur = () => {
    const zone = ref.current;
    if (!zone) return;
    const sel = window.getSelection();
    const sauvee = derniereSelection.current;
    if (document.activeElement !== zone) zone.focus({ preventScroll: true });
    const dedans = sel && sel.rangeCount && zone.contains(sel.getRangeAt(0).commonAncestorContainer);
    const memeEndroit = dedans && sauvee && sel.getRangeAt(0).startContainer === sauvee.startContainer && sel.getRangeAt(0).startOffset === sauvee.startOffset;
    if (sauvee && zone.contains(sauvee.commonAncestorContainer) && !memeEndroit) {
      sel.removeAllRanges();
      sel.addRange(sauvee);
    }
  };

  const exec = (cmd) => {
    remettreCurseur();
    if (cmd === "bold") {
      // Bug connu de certains navigateurs : sur une sélection mélangeant du texte
      // déjà en gras et du texte normal, la commande "bold" retire le gras partout
      // au lieu de tout mettre en gras. On détecte ce cas et on corrige.
      const wasFullyBold = document.queryCommandState("bold");
      document.execCommand("bold", false, null);
      const isFullyBoldNow = document.queryCommandState("bold");
      if (!wasFullyBold && !isFullyBoldNow) {
        document.execCommand("bold", false, null);
      }
    } else if (cmd === "insertUnorderedList") {
      if (!mettreEnPuce(ref.current)) document.execCommand(cmd, false, null);
    } else {
      document.execCommand(cmd, false, null);
    }
    // Le curseur reste là où la commande l'a mis (dans la nouvelle puce) :
    // pas de nouveau focus qui le renverrait à la fin du texte.
    const sel = window.getSelection();
    if (ref.current && !(sel && sel.rangeCount && ref.current.contains(sel.getRangeAt(0).commonAncestorContainer))) remettreCurseur();
    handleInput();
    updateActiveState();
  };
  const preventFocusLoss = (e) => e.preventDefault();
  const handleInput = () => {
    if (ref.current) onChange(htmlSansSrcPhotos(ref.current.innerHTML));
  };
  // Un tiret suivi d'un espace en début de ligne démarre une liste à puces,
  // comme dans un traitement de texte. Le tiret lui-même est effacé.
  const puceAutomatique = () => {
    if (document.queryCommandState("insertUnorderedList")) return false;
    const selection = window.getSelection();
    if (!selection || !selection.isCollapsed || selection.rangeCount === 0) return false;

    const noeud = selection.anchorNode;
    if (!noeud || noeud.nodeType !== 3) return false;

    const avantCurseur = noeud.textContent.slice(0, selection.anchorOffset);
    // Uniquement si la ligne ne contient QUE le tiret jusqu'au curseur.
    if (!/^[-*]$/.test(avantCurseur.trim()) || avantCurseur.trim().length !== avantCurseur.length) return false;

    noeud.textContent = noeud.textContent.slice(selection.anchorOffset);
    const plage = document.createRange();
    plage.setStart(noeud, 0);
    plage.collapse(true);
    selection.removeAllRanges();
    selection.addRange(plage);
    if (!mettreEnPuce(ref.current)) document.execCommand("insertUnorderedList");
    return true;
  };

  const handleKeyDown = (e) => {
    if (e.key === " " && puceAutomatique()) {
      e.preventDefault();
      handleInput();
      updateActiveState();
      return;
    }

    // Dans une liste à puces, Tab imbrique d'un niveau, Maj+Tab remonte d'un niveau.
    if (e.key === "Tab") {
      const inList = document.queryCommandState("insertUnorderedList") || document.queryCommandState("insertOrderedList");
      if (inList) {
        e.preventDefault();
        document.execCommand(e.shiftKey ? "outdent" : "indent");
        handleInput();
      }
    }
  };
  return (
    <div className="rte">
      <div className="rte-toolbar">
        <button type="button" className={active.bold ? "active" : ""} onMouseDown={preventFocusLoss} onClick={() => exec("bold")} title="Gras"><strong>G</strong></button>
        <button type="button" className={active.italic ? "active" : ""} onMouseDown={preventFocusLoss} onClick={() => exec("italic")} title="Italique"><em>I</em></button>
        <button type="button" className={active.underline ? "active" : ""} onMouseDown={preventFocusLoss} onClick={() => exec("underline")} title="Souligné"><u>S</u></button>
        <span className="rte-sep" />
        <button type="button" className={active.list ? "active" : ""} onMouseDown={preventFocusLoss} onClick={() => exec("insertUnorderedList")} title="Liste à puces (Tab pour imbriquer un niveau)">•≡</button>
        {onPhoto && (
          <>
            <span className="rte-sep" />
            <button type="button" className="rte-photo" onMouseDown={(e) => { e.preventDefault(); memoriserCurseur(); }} onClick={() => { memoriserCurseur(); photoRef.current && photoRef.current.click(); }} disabled={photoEnCours} title="Placer une photo ici, à l'endroit du curseur">
              <Icon name="photo" size={15} /> {photoEnCours ? "…" : "Photo"}
            </button>
            <input ref={photoRef} type="file" accept="image/*" multiple hidden onChange={ajouterPhoto} />
          </>
        )}
      </div>
      <div
        ref={ref}
        className="rte-content"
        style={{ minHeight: minHeight || 160 }}
        contentEditable
        suppressContentEditableWarning
        onInput={handleInput}
        onKeyDown={handleKeyDown}
        onKeyUp={updateActiveState}
        onMouseUp={updateActiveState}
        onClick={updateActiveState}
        onFocus={updateActiveState}
        onBlur={memoriserCurseur}
        dangerouslySetInnerHTML={{ __html: initialValue || "" }}
      />
    </div>
  );
}

function SignaturePad({ label, value, onChange }) {
  const canvasRef = useRef(null);
  const drawingRef = useRef(false);
  const lastPos = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !value) return;
    const ctx = canvas.getContext("2d");
    const img = new Image();
    img.onload = () => ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    img.src = value;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const getPos = (e) => {
    const canvas = canvasRef.current;
    const rect = canvas.getBoundingClientRect();
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;
    return { x: (clientX - rect.left) * (canvas.width / rect.width), y: (clientY - rect.top) * (canvas.height / rect.height) };
  };

  const start = (e) => {
    e.preventDefault();
    drawingRef.current = true;
    lastPos.current = getPos(e);
  };
  const move = (e) => {
    if (!drawingRef.current) return;
    e.preventDefault();
    const ctx = canvasRef.current.getContext("2d");
    const pos = getPos(e);
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.strokeStyle = "#1B2733";
    ctx.beginPath();
    ctx.moveTo(lastPos.current.x, lastPos.current.y);
    ctx.lineTo(pos.x, pos.y);
    ctx.stroke();
    lastPos.current = pos;
  };
  const end = () => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    onChange(canvasRef.current.toDataURL());
  };
  const clear = () => {
    const canvas = canvasRef.current;
    canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
    onChange("");
  };

  return (
    <div className="signature-block">
      <div className="signature-label">{label}</div>
      <canvas
        ref={canvasRef}
        width={320}
        height={120}
        className="signature-canvas"
        onMouseDown={start}
        onMouseMove={move}
        onMouseUp={end}
        onMouseLeave={end}
        onTouchStart={start}
        onTouchMove={move}
        onTouchEnd={end}
      />
      <button type="button" className="btn-ghost small" onClick={clear}>Effacer</button>
    </div>
  );
}

const CLE_THEME = "techni-pac-theme";

function themeEnregistre() {
  try {
    return localStorage.getItem(CLE_THEME) === "clair" ? "clair" : "sombre";
  } catch (_e) {
    return "sombre";
  }
}

function appliquerTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme === "clair" ? "clair" : "sombre");
  try {
    localStorage.setItem(CLE_THEME, theme);
  } catch (_e) {
    // Stockage indisponible : le thème s'applique quand même pour cette session.
  }
}

// Couleur d'accent (violet, bleu ou vert), choisie dans Paramètres → Apparence,
// retenue par appareil comme le thème.
const CLE_ACCENT = "techni-pac-accent";
const ACCENTS = [
  { id: "violet", label: "Violet" },
  { id: "bleu", label: "Bleu" },
  { id: "vert", label: "Vert" },
];
function accentEnregistre() {
  try {
    const v = localStorage.getItem(CLE_ACCENT);
    return ACCENTS.some((a) => a.id === v) ? v : "violet";
  } catch (_e) {
    return "violet";
  }
}
function appliquerAccent(accent) {
  const v = ACCENTS.some((a) => a.id === accent) ? accent : "violet";
  document.documentElement.setAttribute("data-accent", v);
  try { localStorage.setItem(CLE_ACCENT, v); } catch (_e) { /* stockage indisponible */ }
}

// Appliqués dès le chargement, avant le premier rendu.
appliquerTheme(themeEnregistre());
appliquerAccent(accentEnregistre());

/* ---------- Préparation des photos ----------
   Les photos prises avec un iPhone sont volumineuses, et souvent au format
   HEIC que la plupart des navigateurs et lecteurs PDF ne savent pas afficher.
   On les redessine donc systématiquement en JPEG redimensionné : le rapport
   reste léger à enregistrer, et la photo s'affiche partout. */
function preparerImage(fichier, maxCote = 1600, qualite = 0.72) {
  return new Promise((resolve, reject) => {
    const lecteur = new FileReader();
    lecteur.onerror = () => reject(new Error("Impossible de lire ce fichier."));
    lecteur.onload = () => {
      const image = new Image();
      // Format non décodable par le navigateur : on conserve le fichier tel quel
      // plutôt que de perdre la photo.
      image.onerror = () => resolve(lecteur.result);
      image.onload = () => {
        try {
          const facteur = Math.min(1, maxCote / Math.max(image.width, image.height));
          const largeur = Math.max(1, Math.round(image.width * facteur));
          const hauteur = Math.max(1, Math.round(image.height * facteur));
          const canvas = document.createElement("canvas");
          canvas.width = largeur;
          canvas.height = hauteur;
          canvas.getContext("2d").drawImage(image, 0, 0, largeur, hauteur);
          resolve(canvas.toDataURL("image/jpeg", qualite));
        } catch (_e) {
          resolve(lecteur.result);
        }
      };
      image.src = lecteur.result;
    };
    lecteur.readAsDataURL(fichier);
  });
}

/* ---------- Photos rangées à part (Supabase Storage) ----------
   Les photos des rapports (et des matériels) étaient enregistrées à
   l'intérieur des rapports : chaque modification d'un rapport faisait
   retélécharger toutes ses photos par chaque appareil (l'essentiel du trafic
   Supabase). Elles sont désormais rangées dans l'espace « photos » de
   Supabase ; le rapport ne garde qu'une référence « stockage:… ». Chaque
   appareil télécharge une photo une seule fois et la garde (IndexedDB).
   Une photo n'est retirée d'un rapport qu'une fois sa copie bien enregistrée. */
const PREFIXE_STOCKAGE = "stockage:";
const SEAU_PHOTOS = "photos";
const TAILLE_MIN_PHOTO = 30000; // en dessous (signatures…), on laisse dans le rapport

const estPhotoStockee = (s) => typeof s === "string" && s.startsWith(PREFIXE_STOCKAGE);
const estPhotoEnLigne = (s) => typeof s === "string" && s.startsWith("data:image/") && s.length > TAILLE_MIN_PHOTO;

// Empreinte d'une photo : la même sur tous les appareils, donc le même
// fichier (pas de doublon si deux appareils la rangent en même temps).
function empreintePhoto(s) {
  let h1 = 2166136261, h2 = 5381;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619);
    h2 = (Math.imul(h2, 33) ^ c) | 0;
  }
  return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36) + s.length.toString(36);
}

// Petite base locale des photos déjà téléchargées.
let basePhotos = null;
function ouvrirBasePhotos() {
  if (!basePhotos) {
    basePhotos = new Promise((ok) => {
      // Base locale bloquée ou indisponible : on s'en passe (téléchargement direct).
      const delai = setTimeout(() => ok(null), 2000);
      const fin = (db) => { clearTimeout(delai); ok(db); };
      try {
        const req = indexedDB.open("techni-pac-photos", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("photos");
        req.onsuccess = () => fin(req.result);
        req.onerror = () => fin(null);
      } catch (_e) { fin(null); }
    });
  }
  return basePhotos;
}
async function lirePhotoLocale(chemin) {
  const db = await ouvrirBasePhotos();
  if (!db) return null;
  return new Promise((ok) => {
    try {
      const req = db.transaction("photos").objectStore("photos").get(chemin);
      req.onsuccess = () => ok(req.result || null);
      req.onerror = () => ok(null);
    } catch (_e) { ok(null); }
  });
}
async function ecrirePhotoLocale(chemin, blob) {
  const db = await ouvrirBasePhotos();
  if (!db) return;
  try { db.transaction("photos", "readwrite").objectStore("photos").put(blob, chemin); } catch (_e) { /* ignoré */ }
}

function dataUrlEnBlob(dataUrl) {
  const [entete, donnees] = dataUrl.split(",");
  const type = (entete.match(/^data:([^;]+)/) || [])[1] || "image/jpeg";
  const binaire = atob(donnees);
  const octets = new Uint8Array(binaire.length);
  for (let i = 0; i < binaire.length; i++) octets[i] = binaire.charCodeAt(i);
  return new Blob([octets], { type });
}
function blobEnDataUrl(blob) {
  return new Promise((ok, ko) => {
    const lecteurFichier = new FileReader();
    lecteurFichier.onload = () => ok(lecteurFichier.result);
    lecteurFichier.onerror = () => ko(new Error("photo illisible"));
    lecteurFichier.readAsDataURL(blob);
  });
}

// Blob d'une photo rangée : d'abord sur l'appareil, sinon téléchargée une fois.
const photosEnCoursDeLecture = new Map();
function blobPhoto(src) {
  const chemin = src.slice(PREFIXE_STOCKAGE.length);
  if (!photosEnCoursDeLecture.has(chemin)) {
    photosEnCoursDeLecture.set(chemin, (async () => {
      const locale = await lirePhotoLocale(chemin);
      if (locale) return locale;
      const { data, error } = await supabase.storage.from(SEAU_PHOTOS).download(chemin);
      if (error || !data) throw new Error(error?.message || "photo introuvable");
      ecrirePhotoLocale(chemin, data);
      return data;
    })().catch((e) => { photosEnCoursDeLecture.delete(chemin); throw e; }));
  }
  return photosEnCoursDeLecture.get(chemin);
}

const urlsPhotos = new Map();
async function urlPhoto(src) {
  if (!estPhotoStockee(src)) return src;
  if (urlsPhotos.has(src)) return urlsPhotos.get(src);
  const url = URL.createObjectURL(await blobPhoto(src));
  urlsPhotos.set(src, url);
  return url;
}

// Image qui accepte indifféremment une photo classique ou rangée à part.
function ImageStockee({ src, alt, className }) {
  const [url, setUrl] = useState(() => (estPhotoStockee(src) ? urlsPhotos.get(src) || "" : src));
  const [erreur, setErreur] = useState(false);
  useEffect(() => {
    let actif = true;
    setErreur(false);
    if (!estPhotoStockee(src)) { setUrl(src); return undefined; }
    urlPhoto(src).then((u) => { if (actif) setUrl(u); }).catch(() => { if (actif) setErreur(true); });
    return () => { actif = false; };
  }, [src]);
  if (erreur) return <span className={"photo-indisponible " + (className || "")} title="Photo indisponible (hors ligne ?)"><Icon name="photo" size={18} /></span>;
  if (!url) return <span className={"photo-chargement " + (className || "")} aria-label="Photo en cours de chargement" />;
  return <img src={url} alt={alt} className={className} />;
}

/* ---------- Photos dans le texte du rapport ----------
   Le texte (Objet, Description, Conclusion, Remarques) ne garde qu'une
   référence : <img data-photo="clé">. Les images elles-mêmes sont dans
   rapport.photosTexte { clé: photo } : rangées à part comme les autres photos,
   et remises à leur place pour l'affichage et le PDF. */
const nouvelleClePhoto = () => "pt" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const IMG_PHOTO_TEXTE = /<img\b[^>]*\sdata-photo="([^"]+)"[^>]*>/g;
// HTML enregistré : sans les images (src retirés).
function htmlSansSrcPhotos(html) {
  return String(html || "").replace(IMG_PHOTO_TEXTE, (m) => m.replace(/\ssrc="[^"]*"/g, ""));
}
// HTML du PDF : images remises en place (photos déjà « en ligne »).
function htmlAvecSrcPhotos(html, photos) {
  if (!html || !String(html).includes("data-photo")) return html || "";
  return String(html).replace(IMG_PHOTO_TEXTE, (m, cle) => {
    const src = photos && photos[cle];
    if (!src || estPhotoStockee(src)) return "";
    return m.replace(/\ssrc="[^"]*"/g, "").replace(/^<img\b/, `<img src="${src}"`);
  });
}
function clesPhotosTexte(...htmls) {
  const cles = new Set();
  htmls.forEach((h) => String(h || "").replace(/data-photo="([^"]+)"/g, (_m, k) => { cles.add(k); return ""; }));
  return cles;
}
// Remplit les images d'un bloc déjà affiché (fiche du rapport, éditeur).
function remplirPhotosTexte(racine, photos, retirerManquantes) {
  if (!racine) return;
  racine.querySelectorAll("img[data-photo]").forEach((img) => {
    const src = photos && photos[img.getAttribute("data-photo")];
    if (!src) { if (retirerManquantes) img.remove(); return; }
    if (estPhotoStockee(src)) urlPhoto(src).then((u) => { if (img.getAttribute("src") !== u) img.setAttribute("src", u); }).catch(() => {});
    else if (img.getAttribute("src") !== src) img.setAttribute("src", src);
  });
}
function HtmlAvecPhotos({ html, photos, className }) {
  const ref = useRef(null);
  useEffect(() => { remplirPhotosTexte(ref.current, photos, true); }, [html, photos]);
  return <div ref={ref} className={className} dangerouslySetInnerHTML={{ __html: html }} />;
}

// Copie d'un objet (rapport…) dont les photos rangées sont remises en ligne :
// pour fabriquer le PDF, qui a besoin des images elles-mêmes.
async function avecPhotosEnLigne(valeur) {
  if (estPhotoStockee(valeur)) {
    try { return await blobEnDataUrl(await blobPhoto(valeur)); } catch (_e) { return ""; }
  }
  if (Array.isArray(valeur)) return Promise.all(valeur.map(avecPhotosEnLigne));
  if (valeur && typeof valeur === "object") {
    const sortie = {};
    for (const [cle, v] of Object.entries(valeur)) sortie[cle] = await avecPhotosEnLigne(v);
    return sortie;
  }
  return valeur;
}
async function htmlRapportAvecPhotos(r, settings, clients) {
  return buildReportHtml(await avecPhotosEnLigne(r), settings, clients);
}

// Photos encore « en ligne » dans un objet.
function photosEnLigne(valeur, liste = []) {
  if (estPhotoEnLigne(valeur)) liste.push(valeur);
  else if (Array.isArray(valeur)) valeur.forEach((v) => photosEnLigne(v, liste));
  else if (valeur && typeof valeur === "object") Object.values(valeur).forEach((v) => photosEnLigne(v, liste));
  return liste;
}
function remplacerPhotos(valeur, table) {
  if (estPhotoEnLigne(valeur) && table.has(valeur)) return table.get(valeur);
  if (Array.isArray(valeur)) return valeur.map((v) => remplacerPhotos(v, table));
  if (valeur && typeof valeur === "object") {
    const sortie = {};
    for (const [cle, v] of Object.entries(valeur)) sortie[cle] = remplacerPhotos(v, table);
    return sortie;
  }
  return valeur;
}

// Range une photo dans Supabase Storage et renvoie sa référence.
async function rangerPhoto(dossier, dataUrl) {
  const blob = dataUrlEnBlob(dataUrl);
  const ext = blob.type === "image/png" ? "png" : blob.type === "image/heic" ? "heic" : "jpg";
  const chemin = `${dossier}/${empreintePhoto(dataUrl)}.${ext}`;
  const { error } = await supabase.storage.from(SEAU_PHOTOS).upload(chemin, blob, { contentType: blob.type, upsert: true });
  if (error) throw new Error(error.message);
  ecrirePhotoLocale(chemin, blob);
  return PREFIXE_STOCKAGE + chemin;
}

/* Rangement progressif : les rapports et fiches clients qui contiennent
   encore des photos (anciens, ou tout juste enregistrés) voient leurs photos
   rangées à part, un élément à la fois, puis l'élément est réenregistré avec
   les seules références. Si l'espace « photos » n'existe pas encore (script
   SQL pas lancé) ou sans réseau, on réessaie plus tard, sans rien perdre. */
function useRangementPhotos({ reports, clients, upsertReport, upsertClient }) {
  const enCours = useRef(false);
  const pause = useRef(0);
  const reportsRef = useRef(reports);
  const clientsRef = useRef(clients);
  reportsRef.current = reports;
  clientsRef.current = clients;
  const [tic, setTic] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTic((x) => x + 1), 60000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (enCours.current || Date.now() < pause.current) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    const aRanger = [
      ...reports.filter((r) => photosEnLigne(r).length).map((r) => ({ table: "rapports", element: r })),
      ...clients.filter((c) => photosEnLigne(c.machines || []).length).map((c) => ({ table: "clients", element: c })),
    ];
    if (!aRanger.length) return;
    enCours.current = true;
    (async () => {
      try {
        for (const { table, element } of aRanger.slice(0, 5)) {
          const table2 = new Map();
          for (const photo of photosEnLigne(table === "clients" ? element.machines : element)) {
            if (!table2.has(photo)) table2.set(photo, await rangerPhoto(`${table}/${element.id}`, photo));
          }
          // Version la plus récente de l'élément (il a pu changer pendant l'envoi).
          const actuel = (table === "rapports" ? reportsRef.current : clientsRef.current).find((x) => x.id === element.id);
          if (!actuel) continue;
          if (table === "rapports") {
            const nouveau = remplacerPhotos(actuel, table2);
            // Le PDF déjà rangé dans OneDrive reste le bon : mêmes photos.
            if (actuel.onedrive?.signature && actuel.onedrive.signature === empreinteRapport(actuel)) {
              nouveau.onedrive = { ...actuel.onedrive, signature: empreinteRapport(nouveau) };
            }
            upsertReport(nouveau);
          } else {
            upsertClient({ ...actuel, machines: remplacerPhotos(actuel.machines, table2) });
          }
        }
      } catch (e) {
        // Espace photos absent, réseau… : nouvel essai dans 10 minutes.
        console.warn("Rangement des photos :", e?.message || e);
        pause.current = Date.now() + 10 * 60000;
      } finally {
        enCours.current = false;
        // Il en reste : on enchaîne (sauf en pause après une erreur).
        if (aRanger.length > 5 && Date.now() >= pause.current) setTimeout(() => setTic((x) => x + 1), 1500);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reports, clients, tic]);
}

/* ---------- Champ d'adresse avec suggestions ----------
   Propose des adresses au fil de la frappe, à partir de la Base Adresse
   Nationale (service public gratuit, sans clé — celui qu'utilise déjà la carte
   des secteurs). On n'interroge le service qu'à partir de 4 caractères et après
   un court temps d'arrêt dans la frappe, pour ne pas l'appeler à chaque lettre.
   La saisie libre reste toujours possible : les suggestions sont une aide, pas
   une obligation. */
function AdresseInput({ value, onChange, onSelectAdresse, placeholder }) {
  const [suggestions, setSuggestions] = useState([]);
  const [ouvert, setOuvert] = useState(false);
  const [actif, setActif] = useState(-1);
  const saisieUtilisateur = useRef(false);
  const wrapRef = useRef(null);

  useEffect(() => {
    // On ne cherche que lorsque c'est l'utilisateur qui tape, pas lorsque le
    // champ est rempli par l'application (ouverture d'une fiche existante...).
    if (!saisieUtilisateur.current) return;
    const recherche = (value || "").trim();
    if (recherche.length < 4) {
      setSuggestions([]);
      setOuvert(false);
      return;
    }
    const controleur = new AbortController();
    const minuteur = setTimeout(async () => {
      try {
        const res = await fetch(
          `https://api-adresse.data.gouv.fr/search/?q=${encodeURIComponent(recherche)}&limit=5&autocomplete=1`,
          { signal: controleur.signal }
        );
        if (!res.ok) return;
        const data = await res.json();
        const liste = (data.features || []).map((f) => f.properties).filter((p) => p && p.label);
        setSuggestions(liste);
        setOuvert(liste.length > 0);
        setActif(-1);
      } catch (_e) {
        // Pas de réseau ou service indisponible : on laisse simplement la saisie libre.
      }
    }, 250);
    return () => {
      clearTimeout(minuteur);
      controleur.abort();
    };
  }, [value]);

  useEffect(() => {
    const fermerSiClicDehors = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOuvert(false);
    };
    document.addEventListener("mousedown", fermerSiClicDehors);
    document.addEventListener("touchstart", fermerSiClicDehors);
    return () => {
      document.removeEventListener("mousedown", fermerSiClicDehors);
      document.removeEventListener("touchstart", fermerSiClicDehors);
    };
  }, []);

  const choisir = (p) => {
    saisieUtilisateur.current = false;
    onChange(p.label);
    if (onSelectAdresse) onSelectAdresse(p);
    setOuvert(false);
    setSuggestions([]);
  };

  const auClavier = (e) => {
    if (!ouvert || suggestions.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActif((i) => Math.min(i + 1, suggestions.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActif((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter" && actif >= 0) {
      e.preventDefault();
      choisir(suggestions[actif]);
    } else if (e.key === "Escape") {
      setOuvert(false);
    }
  };

  return (
    <div className="client-select" ref={wrapRef}>
      <input
        value={value}
        onChange={(e) => { saisieUtilisateur.current = true; onChange(e.target.value); }}
        onKeyDown={auClavier}
        placeholder={placeholder}
        autoComplete="off"
      />
      {ouvert && suggestions.length > 0 && (
        <ul className="client-select-list">
          {suggestions.map((p, i) => (
            <li
              key={p.id || i}
              className={i === actif ? "actif" : ""}
              // onMouseDown plutôt qu'onClick : le choix est pris en compte avant
              // que le champ ne perde le focus et ne referme la liste.
              onMouseDown={(e) => { e.preventDefault(); choisir(p); }}
            >
              <span className="client-select-nom">{p.name}</span>
              <span className="client-select-sub">{[p.postcode, p.city].filter(Boolean).join(" ")}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ---------- Informations légales d'une entreprise ----------
   Le SIREN porte une clé de contrôle : une faute de frappe ou deux chiffres
   intervertis se détectent sans aucun accès réseau. Et le numéro de TVA
   intracommunautaire français se calcule à partir du SIREN, il n'y a donc
   jamais besoin de le saisir. */
function sirenCleValide(siren) {
  const c = (siren || "").replace(/\D/g, "");
  if (c.length !== 9) return false;
  let somme = 0;
  for (let i = 0; i < 9; i++) {
    let n = Number(c[i]);
    if (i % 2 === 1) { n *= 2; if (n > 9) n -= 9; }
    somme += n;
  }
  return somme % 10 === 0;
}

function tvaDepuisSiren(siren) {
  const c = (siren || "").replace(/\D/g, "");
  if (c.length !== 9) return "";
  const cle = (12 + 3 * (Number(c) % 97)) % 97;
  return "FR" + String(cle).padStart(2, "0") + c;
}

// Affichage par groupes de trois chiffres, à la saisie comme à la lecture.
function formaterSiren(valeur) {
  const c = String(valeur || "").replace(/\D/g, "").slice(0, 9);
  return (c.match(/.{1,3}/g) || []).join(" ");
}

// Interroge l'annuaire officiel des entreprises (service public gratuit, sans
// clé). Renvoie une liste normalisée, ou une liste vide si le service est
// indisponible — la saisie libre reste toujours possible.
async function rechercherEntreprises(texte, signal) {
  const q = (texte || "").trim();
  if (q.length < 3) return [];
  const res = await fetch(
    `https://recherche-entreprises.api.gouv.fr/search?q=${encodeURIComponent(q)}&per_page=5`,
    { signal }
  );
  if (!res.ok) return [];
  const data = await res.json();
  return (data.results || []).map((e) => {
    const siege = e.siege || {};
    const adresse = [siege.numero_voie, siege.type_voie, siege.libelle_voie]
      .filter(Boolean)
      .join(" ")
      .trim();
    return {
      nom: e.nom_raison_sociale || e.nom_complet || "",
      siren: e.siren || "",
      adresse: [adresse || siege.adresse || "", siege.code_postal || "", siege.libelle_commune || ""]
        .filter(Boolean)
        .join(" ")
        .trim(),
      ville: [siege.code_postal, siege.libelle_commune].filter(Boolean).join(" "),
      fermee: e.etat_administratif === "C",
    };
  }).filter((e) => e.nom && e.siren);
}

/* ---------- Champ « Raison sociale » avec recherche dans l'annuaire ----------
   Choisir une entreprise dans la liste remplit d'un coup la raison sociale, le
   SIREN et le numéro de TVA : plus rien n'est saisi à la main, donc plus
   d'erreur possible sur les informations légales. */
function EntrepriseInput({ value, onChange, onSelectEntreprise, placeholder }) {
  const [suggestions, setSuggestions] = useState([]);
  const [ouvert, setOuvert] = useState(false);
  const [recherche, setRecherche] = useState(false);
  const saisieUtilisateur = useRef(false);
  const wrapRef = useRef(null);

  useEffect(() => {
    if (!saisieUtilisateur.current) return;
    const texte = (value || "").trim();
    if (texte.length < 3) {
      setSuggestions([]);
      setOuvert(false);
      return;
    }
    const controleur = new AbortController();
    const minuteur = setTimeout(async () => {
      setRecherche(true);
      try {
        const liste = await rechercherEntreprises(texte, controleur.signal);
        setSuggestions(liste);
        setOuvert(liste.length > 0);
      } catch (_e) {
        // Service indisponible ou hors ligne : on laisse la saisie libre.
      }
      setRecherche(false);
    }, 300);
    return () => {
      clearTimeout(minuteur);
      controleur.abort();
    };
  }, [value]);

  useEffect(() => {
    const fermerSiClicDehors = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOuvert(false);
    };
    document.addEventListener("mousedown", fermerSiClicDehors);
    document.addEventListener("touchstart", fermerSiClicDehors);
    return () => {
      document.removeEventListener("mousedown", fermerSiClicDehors);
      document.removeEventListener("touchstart", fermerSiClicDehors);
    };
  }, []);

  const choisir = (e) => {
    saisieUtilisateur.current = false;
    onSelectEntreprise(e);
    setOuvert(false);
    setSuggestions([]);
  };

  return (
    <div className="client-select" ref={wrapRef}>
      <input
        value={value}
        onChange={(e) => { saisieUtilisateur.current = true; onChange(e.target.value); }}
        placeholder={placeholder}
        autoComplete="off"
      />
      {recherche && <span className="hint">Recherche dans l'annuaire des entreprises...</span>}
      {ouvert && suggestions.length > 0 && (
        <ul className="client-select-list">
          {suggestions.map((e) => (
            <li key={e.siren} onMouseDown={(ev) => { ev.preventDefault(); choisir(e); }}>
              <span className="client-select-nom">
                {e.nom}
                {e.fermee && <span className="pill pill-alert entreprise-fermee">fermée</span>}
              </span>
              <span className="client-select-sub">SIREN {formaterSiren(e.siren)}{e.ville ? " · " + e.ville : ""}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ---------- Champ « Client » : menu déroulant avec recherche ----------
   La liste native <datalist> du navigateur se comporte de façon inégale d'un
   navigateur et d'un appareil à l'autre : on gère donc nous-mêmes l'ouverture,
   le filtrage (insensible à la casse et aux accents) et la sélection. La saisie
   libre reste possible, pour les prospects qui ne sont pas encore en fiche. */
// Fiches les plus proches d'un nom saisi : celles qui contiennent tous ses
// mots (« POUYFOURCAT » → « POUYFOURCAT David »), sinon les noms qui se
// ressemblent (faute de frappe). Trois au plus.
function fichesProches(clients, saisi) {
  const norm = (t) => String(t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
  const mots = norm(saisi).split(" ").filter((m) => m.length >= 2);
  if (!mots.length) return [];
  const motsDe = (c) => [...norm(c.nom).split(" "), ...norm(c.raisonSociale).split(" ")].filter(Boolean);
  const contient = clients.filter((c) => { const m = new Set(motsDe(c)); return mots.every((x) => m.has(x)); });
  if (contient.length) return contient.slice(0, 3);
  const distance = (a, b) => {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length][b.length];
  };
  // Chaque mot saisi doit ressembler à un mot de la fiche.
  const note = (c) => {
    const mf = motsDe(c);
    let total = 0;
    for (const m of mots) {
      const meilleur = Math.max(0, ...mf.map((x) => 1 - distance(m, x) / Math.max(m.length, x.length)));
      if (meilleur < 0.7) return 0;
      total += meilleur;
    }
    return total / mots.length;
  };
  return clients.map((c) => ({ c, n: note(c) })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n).slice(0, 3).map((x) => x.c);
}

function ClientSearchSelect({ clients, value, onChange, placeholder }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState(value || "");
  const wrapRef = useRef(null);

  // Pour un client professionnel, on affiche sa raison sociale plutôt que le
  // nom du contact. La valeur réellement enregistrée reste le nom de la fiche,
  // qui sert de lien avec les rapports, les devis et les factures.
  const libelle = libelleClient;
  const libellePourValeur = (v) => {
    const c = clients.find((cl) => cl.nom === v);
    return c ? libelle(c) : (v || "");
  };

  useEffect(() => { setQuery(libellePourValeur(value)); }, [value, clients]);

  useEffect(() => {
    const fermerSiClicDehors = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener("mousedown", fermerSiClicDehors);
    document.addEventListener("touchstart", fermerSiClicDehors);
    return () => {
      document.removeEventListener("mousedown", fermerSiClicDehors);
      document.removeEventListener("touchstart", fermerSiClicDehors);
    };
  }, []);

  const sansAccent = (t) => (t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const tries = [...clients].sort((a, b) => libelleClient(a).localeCompare(libelleClient(b), "fr", { sensitivity: "base" }));
  const recherche = sansAccent(query).trim();
  const filtres = recherche
    ? tries.filter((c) => sansAccent(c.nom).includes(recherche) || sansAccent(c.raisonSociale).includes(recherche))
    : tries;

  const choisir = (c) => { setQuery(libelle(c)); onChange(c.nom); setOpen(false); };

  return (
    <div className="client-select" ref={wrapRef}>
      <input
        value={query}
        onChange={(e) => { setQuery(e.target.value); onChange(e.target.value); setOpen(true); }}
        onClick={() => setOpen(true)}
        placeholder={placeholder}
        autoComplete="off"
      />
      <button type="button" className="client-select-arrow" onClick={() => setOpen(!open)} tabIndex={-1} aria-label="Dérouler la liste des clients">
        <Icon name="chevronDown" size={16} />
      </button>
      {open && (
        <ul className="client-select-list">
          {filtres.map((c) => (
            <li key={c.id} onClick={() => choisir(c)}>
              <span className="client-select-nom">{libelle(c)}</span>
              {libelle(c) !== c.nom && <span className="client-select-sub">{c.nom}</span>}
            </li>
          ))}
          {filtres.length === 0 && (
            <li className="client-select-empty">Aucun client ne correspond — le nom saisi sera conservé tel quel.</li>
          )}
        </ul>
      )}
    </div>
  );
}

function ReportForm({ clients, settings, reportType, setReportType, editingReport, prefillClient, prefillPlanningTaskId, prefillAdresseSite, onCancel, onSubmit, onPreview, bouteilles = [], mouvementsFluide = [] }) {
  const isEditing = !!editingReport;
  // Liste des clients triée alphabétiquement (accents et casse ignorés).
  const clientsTries = [...clients].sort((a, b) =>
    (a.nom || "").localeCompare(b.nom || "", "fr", { sensitivity: "base" })
  );
  // Aucun client présélectionné sur un nouveau rapport : le champ reste vide
  // tant que l'utilisateur n'a pas choisi (ou tapé) un nom.
  const initialClient = editingReport?.client || prefillClient || "";
  const [client, setClient] = useState(initialClient);
  const [installation, setInstallation] = useState(() => {
    if (editingReport?.installation) return editingReport.installation;
    const c = clients.find((cl) => cl.nom === initialClient);
    return c?.machines?.[0]?.type || installTypes[0];
  });
  const [date, setDate] = useState(editingReport?.date || new Date().toLocaleDateString("fr-FR"));
  // Adresse du lieu d'intervention, laissée vide quand elle est identique à
  // celle de la fiche client.
  const [adresseSite, setAdresseSite] = useState(editingReport?.adresseSite || prefillAdresseSite || "");
  // Conclusion et remarques mises en forme : gardées dans des refs, comme
  // l'objet et la description (l'éditeur ne doit pas être redessiné à chaque frappe).
  const remarquesRef = useRef(editingReport?.remarques || "");
  const conclusionRef = useRef(editingReport?.conclusion || "");
  const introRef = useRef(editingReport?.intro || "");
  const descriptionLibreRef = useRef(editingReport?.descriptionLibre || "");
  const [showDescriptionLibre, setShowDescriptionLibre] = useState(!!editingReport?.descriptionLibre); // conservé pour compat (non utilisé)
  const [pieces, setPieces] = useState(editingReport?.pieces || "");
  const [facturable, setFacturable] = useState(editingReport?.facturable ?? true);
  const [montant, setMontant] = useState(editingReport?.montant || "");
  const [tva, setTva] = useState(codeTvaPennylane(editingReport?.tva || settings.pennylane?.tvaParDefaut) || "FR_200");
  // Décoché par défaut : l'intervention n'est validée que lorsque le
  // technicien le décide (case cochée, ou bouton « Valider » sur le rapport).
  const [marquerEffectue, setMarquerEffectue] = useState(editingReport?.valide ?? false);
  const [devisAEffectuer, setDevisAEffectuer] = useState(editingReport?.devisAEffectuer || "");
  const [fluides, setFluides] = useState(() => (Array.isArray(editingReport?.fluides) ? editingReport.fluides : []));
  const [photos, setPhotos] = useState(editingReport?.photos || []);
  // Aucune checklist n'est pré-remplie : sur un nouveau rapport, on choisit
  // soi-même le ou les modèles à insérer.
  const [checklists, setChecklists] = useState(() => normalizeChecklists(editingReport));
  const [tables, setTables] = useState(editingReport?.tables || []);
  const [showMachinesSection, setShowMachinesSection] = useState(false);
  // Retient si le matériel affiché provient d'une reprise automatique depuis la
  // fiche client : dans ce cas seulement, changer de client le remplace. Du
  // matériel saisi ou corrigé à la main n'est jamais écrasé.
  const materielRepris = useRef(false);

  // Matériel installé (mise en service et dépannage) — même fonctionnement que
  // dans la fiche client : plusieurs matériels, chacun avec ses groupes
  // extérieurs et unités intérieures. Aucun matériel vide n'est pré-créé : le
  // compteur part de zéro.
  const [machines, setMachines] = useState(() => {
    const existantes = (editingReport?.machines || []).map((m, i) => ({
      id: "m" + i + "_" + Date.now(),
      type: m.type || installTypes[0],
      date: m.date || new Date().toLocaleDateString("fr-FR"),
      exterieur: normalizeUnits(m.exterieur).map(unitePropre),
      interieur: normalizeUnits(m.interieur).map(unitePropre),
    }));
    if (existantes.length > 0) return existantes;

    // Nouveau rapport ouvert avec un client déjà connu (depuis le planning ou
    // la fiche client) : on reprend d'emblée le matériel de sa fiche.
    if (!editingReport && initialClient) {
      const duClient = machinesDepuisFiche(clients.find((cl) => cl.nom === initialClient));
      materielRepris.current = duClient.length > 0;
      return duClient;
    }
    return [];
  });
  const [signatureTech, setSignatureTech] = useState(editingReport?.signatureTech || "");
  const [signatureClient, setSignatureClient] = useState(editingReport?.signatureClient || "");
  // Client absent : la mention « CLIENT ABSENT » remplace sa signature.
  const [clientAbsent, setClientAbsent] = useState(!!editingReport?.clientAbsent);
  const descriptionRef = useRef(editingReport?.description || "");
  const fileRef = useRef();

  // Quand on choisit un client déjà enregistré, on reprend automatiquement le
  // type de son premier matériel installé ET la totalité du matériel de sa
  // fiche — sans écraser la valeur d'un rapport ouvert en modification (d'où le
  // saut du tout premier rendu).
  // Fiche du client sélectionné : sert à reprendre son adresse par défaut et à
  // indiquer, sous le champ, celle qui figurera sur le rapport.
  const ficheClient = clients.find((c) => c.nom === client);

  const premierRendu = useRef(true);
  useEffect(() => {
    if (premierRendu.current) { premierRendu.current = false; return; }
    const c = clients.find((cl) => cl.nom === client);
    const type = c?.machines?.[0]?.type;
    if (type) setInstallation(type);

    setMachines((actuelles) => {
      if (actuelles.length > 0 && !materielRepris.current) return actuelles;
      const duClient = machinesDepuisFiche(c);
      materielRepris.current = duClient.length > 0;
      return duClient;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);

  useEffect(() => {
    if (isEditing) return;
    setChecklists([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reportType]);

  const [photosEnCours, setPhotosEnCours] = useState(false);
  const [photosErreur, setPhotosErreur] = useState(null);
  // Photos placées dans le texte (Objet, Description, Conclusion, Remarques).
  const [photosTexte, setPhotosTexte] = useState(() => editingReport?.photosTexte || {});
  const ajouterPhotoTexte = (cle, image) => setPhotosTexte((p) => ({ ...p, [cle]: image }));

  const handlePhotos = async (e) => {
    const fichiers = Array.from(e.target.files || []);
    // On vide la sélection tout de suite : sans cela, reprendre exactement la
    // même photo ne déclenche aucun événement et semble ne rien faire.
    e.target.value = "";
    if (fichiers.length === 0) return;

    setPhotosEnCours(true);
    setPhotosErreur(null);
    // Traitement une par une : plus lent, mais un iPhone ne sature pas sa
    // mémoire sur une série de photos en pleine résolution.
    for (const fichier of fichiers) {
      try {
        const image = await preparerImage(fichier);
        setPhotos((p) => [...p, image]);
      } catch (err) {
        setPhotosErreur("Une photo n'a pas pu être ajoutée : " + String(err?.message || err));
      }
    }
    setPhotosEnCours(false);
  };

  const retirerPhoto = (index) => setPhotos((p) => p.filter((_, i) => i !== index));

  // Dès que l'utilisateur touche au matériel, il devient le sien : un changement
  // de client ne le remplacera plus.
  const addMachine = () => { materielRepris.current = false; setMachines((list) => [...list, blankMachine()]); };
  const updateMachine = (id, next) => { materielRepris.current = false; setMachines((list) => list.map((m) => (m.id === id ? next : m))); };
  const removeMachine = (id) => { materielRepris.current = false; setMachines((list) => list.filter((m) => m.id !== id)); };
  // On ne conserve que les matériels réellement renseignés.
  const cleanMachines = () =>
    machines
      .filter((m) =>
        m.exterieur.some((u) => u.marque.trim() || u.serie.trim()) ||
        m.interieur.some((u) => u.marque.trim() || u.serie.trim())
      )
      .map(({ id, ...m }) => m);

  const addTable = () => setTables((t) => [...t, { id: "tbl" + Date.now(), nom: "", rows: [["", ""], ["", ""]], afterItemId: "__end__" }]);
  const updateTable = (id, next) => setTables((list) => list.map((t) => (t.id === id ? next : t)));
  const removeTable = (id) => setTables((list) => list.filter((t) => t.id !== id));
  // Deux tableaux échangent leur place : leur rang dans la liste ET leur
  // position dans le rapport (« après telle ligne de la checklist »).
  const echangerTables = (idA, idB) => setTables((list) => {
    const ia = list.findIndex((t) => t.id === idA);
    const ib = list.findIndex((t) => t.id === idB);
    if (ia < 0 || ib < 0) return list;
    const a = list[ia], b = list[ib];
    const suivant = [...list];
    suivant[ia] = { ...b, afterItemId: a.afterItemId || "__end__" };
    suivant[ib] = { ...a, afterItemId: b.afterItemId || "__end__" };
    return suivant;
  });
  const insertTemplateTable = (templateId) => {
    const tpl = (settings.tableaux || []).find((t) => t.id === templateId);
    if (!tpl) return;
    setTables((list) => [...list, { id: "tbl" + Date.now(), nom: tpl.nom || "", rows: tpl.rows.map((row) => [...row]), afterItemId: "__end__" }]);
  };

  // On retire les lignes vides et les checklists devenues vides avant l'enregistrement.
  const cleanChecklists = () =>
    checklists
      .map((cl) => ({ ...cl, items: (cl.items || []).filter((it) => it.label.trim()) }))
      .filter((cl) => cl.items.length > 0);

  const buildReport = () => {
    const base = {
      id: isEditing ? editingReport.id : "r" + Date.now(),
      type: reportType, client, date, installation, photos, signatureTech,
      signatureClient: clientAbsent ? "" : signatureClient,
      clientAbsent: clientAbsent || undefined,
      planningTaskId: isEditing ? editingReport.planningTaskId : (prefillPlanningTaskId || undefined),
      valide: marquerEffectue,
      // Charges / récupérations complètes seulement (bouteille et quantité).
      fluides: fluides.filter((o) => o.bouteille && nombreFr(o.kg) > 0).map((o) => ({ ...o, kg: Math.round(nombreFr(o.kg) * 1000) / 1000 })),
    };
    // Seules les photos encore présentes dans le texte sont gardées.
    const cles = clesPhotosTexte(introRef.current, reportType === "mise_en_service" || reportType === "entretien" ? descriptionLibreRef.current : descriptionRef.current, conclusionRef.current, remarquesRef.current);
    const gardees = Object.fromEntries(Object.entries(photosTexte).filter(([k]) => cles.has(k)));
    if (Object.keys(gardees).length) base.photosTexte = gardees;
    if (reportType === "mise_en_service") {
      return { ...base, adresseSite, intro: introRef.current, machines: cleanMachines(), checklists: cleanChecklists(), tables, descriptionLibre: descriptionLibreRef.current, conclusion: htmlOuVide(conclusionRef.current), remarques: htmlOuVide(remarquesRef.current), montant, tva, devisAEffectuer };
    } else if (reportType === "entretien") {
      return { ...base, adresseSite, intro: introRef.current, machines: cleanMachines(), checklists: cleanChecklists(), tables, descriptionLibre: descriptionLibreRef.current, conclusion: htmlOuVide(conclusionRef.current), remarques: htmlOuVide(remarquesRef.current), montant, tva, devisAEffectuer };
    } else {
      return { ...base, adresseSite, intro: introRef.current, machines: cleanMachines(), description: descriptionRef.current, checklists: cleanChecklists(), tables, pieces, facturable, conclusion: htmlOuVide(conclusionRef.current), remarques: htmlOuVide(remarquesRef.current), montant, tva, devisAEffectuer };
    }
  };

  // Nom de client qui ne correspond à aucune fiche : on le signale avant
  // d'enregistrer (sinon pas d'historique, et une facture sans adresse).
  const [verifClient, setVerifClient] = useState(null); // { saisi, suggestions }
  const submit = () => {
    if (!clients.some((c) => c.nom === client)) {
      setVerifClient({ saisi: client.trim(), suggestions: fichesProches(clients, client) });
      return;
    }
    onSubmit(buildReport());
  };
  const enregistrerAvec = (nom) => { setVerifClient(null); setClient(nom); onSubmit({ ...buildReport(), client: nom }); };
  const preview = () => onPreview(buildReport());

  return (
    <div className="card form-card">
      <div className="type-toggle">
        {isEditing ? (
          <div className="toggle-btn active" style={{ cursor: "default" }}>{labelType(reportType)} <span className="hint-inline">(type non modifiable)</span></div>
        ) : (
          [
            ["mise_en_service", "Mise en service"],
            ["entretien", "Entretien"],
            ["diagnostic", "Diagnostic / dépannage"],
          ].map(([id, label]) => (
            <button key={id} className={"toggle-btn" + (reportType === id ? " active" : "")} onClick={() => setReportType(id)}>
              {label}
            </button>
          ))
        )}
      </div>

      {settings?.technicien?.nom && (
        <div className="form-technicien">
          <span className="report-tech">Technicien : {settings.technicien.nom}</span>
        </div>
      )}

      <div className="form-grid">
        <div className="field-col">
          Client
          <ClientSearchSelect
            clients={clients}
            value={client}
            onChange={setClient}
            placeholder="Taper les premières lettres du nom, ou dérouler la liste"
          />
        </div>
        <label>Type d'installation
          <select value={installation} onChange={(e) => setInstallation(e.target.value)}>
            {installTypes.map((t) => <option key={t}>{t}</option>)}
          </select>
        </label>
        <label>Date
          <input type="date" value={frToIso(date)} onChange={(e) => setDate(isoToFr(e.target.value))} />
        </label>

        <div className="field-col grid-full">
          Adresse du site
          <AdresseInput
            value={adresseSite}
            onChange={setAdresseSite}
            placeholder={ficheClient && ficheClient.adresse ? "Laisser vide pour utiliser l'adresse de la fiche client" : "Adresse où s'est déroulée l'intervention"}
          />
          <span className="hint">
            {adresseSite.trim()
              ? "Cette adresse figurera sur le rapport et le PDF, à la place de celle de la fiche client."
              : ficheClient && ficheClient.adresse
              ? `Adresse de la fiche client utilisée : ${ficheClient.adresse}`
              : "Aucune adresse dans la fiche de ce client : indiquez-la ici pour qu'elle figure sur le rapport."}
          </span>
        </div>
      </div>

      {reportType === "mise_en_service" && (
        <>
          <div className="block field-block mb-lg">
            <div className="field-caption">Objet</div>
            <RichTextEditor initialValue={editingReport?.intro || ""} photos={photosTexte} onPhoto={ajouterPhotoTexte} onChange={(html) => { introRef.current = html; }} minHeight={100} />
          </div>

          <div className="block mt">
            <button type="button" className="machine-section-toggle section-toggle-bar" onClick={() => setShowMachinesSection(!showMachinesSection)}>
              <span>Matériel installé ({machines.length})</span>
              <Icon name={showMachinesSection ? "chevronDown" : "chevronRight"} size={18} />
            </button>
            {showMachinesSection && (
              <div className="mt">
                {machines.map((m, i) => (
                  <CollapsibleMachineCard
                    key={m.id}
                    machine={m}
                    index={i}
                    defaultOpen
                    onChange={(next) => updateMachine(m.id, next)}
                    onRemove={() => removeMachine(m.id)}
                    removable
                  />
                ))}
                {machines.length === 0 && <p className="empty">Aucun matériel renseigné.</p>}
                <button type="button" className="btn-ghost small" onClick={addMachine}>
                  <Icon name="plus" size={14} /> Ajouter un matériel
                </button>
              </div>
            )}
          </div>

          <div className="block field-block">
            <div className="field-caption">Description</div>
            <RichTextEditor initialValue={editingReport?.descriptionLibre || ""} photos={photosTexte} onPhoto={ajouterPhotoTexte} onChange={(html) => { descriptionLibreRef.current = html; }} minHeight={160} />
          </div>

          <ChecklistsSection checklists={checklists} setChecklists={setChecklists} settings={settings} reportType="mise_en_service" />

          <TablesSection tables={tables} checklist={allChecklistItems(checklists)} settings={settings} updateTable={updateTable} removeTable={removeTable} echangerTables={echangerTables} addTable={addTable} insertTemplateTable={insertTemplateTable} />

          <div className="block mt field-block">
            <div className="field-caption">Conclusion</div>
            <RichTextEditor initialValue={texteEnHtml(editingReport?.conclusion)} photos={photosTexte} onPhoto={ajouterPhotoTexte} onChange={(html) => { conclusionRef.current = html; }} minHeight={80} />
            <span className="hint">Le titre « Conclusion » n'apparaît dans le rapport que si ce champ est rempli.</span>
          </div>

          <div className="block mt field-block">
            <div className="field-caption">Remarques</div>
            <RichTextEditor initialValue={texteEnHtml(editingReport?.remarques)} photos={photosTexte} onPhoto={ajouterPhotoTexte} onChange={(html) => { remarquesRef.current = html; }} minHeight={80} />
            <span className="hint">Le titre « Remarques » n'apparaît dans le rapport que si ce champ est rempli.</span>
          </div>

          <div className="form-grid">
            <label>Montant HT de l'intervention (€, facultatif)
              <input type="number" step="0.01" min="0" value={montant} onChange={(e) => setMontant(e.target.value)} placeholder="Ex : 120" />
              <span className="hint montant-ttc">{montantTtcRapport(montant, tva)}</span>
            </label>
            <label>TVA applicable
              <select value={tva} onChange={(e) => setTva(e.target.value)}>
                <option value="FR_200">20 % (taux normal)</option>
                <option value="FR_100">10 % (taux intermédiaire)</option>
                <option value="FR_55">5,5 % (taux réduit)</option>
                <option value="FR_021">2,1 % (taux particulier)</option>
              </select>
            </label>
          </div>
          <span className="hint">Utilisés pour la facturation. Si la synchronisation Pennylane est activée et qu'aucun devis n'est à effectuer, la facture est créée automatiquement à l'enregistrement avec ce taux.</span>

          <label className="block">Devis à effectuer (facultatif)
            <textarea rows={2} value={devisAEffectuer} onChange={(e) => setDevisAEffectuer(e.target.value)} placeholder="Ex : proposer une extension de garantie, prévoir devis ~120 €" />
            <span className="hint">Renseigné, ce champ crée automatiquement une ligne dans l'onglet Devis → « à faire ».</span>
          </label>
        </>
      )}

      {reportType === "entretien" && (
        <>
          <div className="block field-block mb-lg">
            <div className="field-caption">Objet</div>
            <RichTextEditor initialValue={editingReport?.intro || ""} photos={photosTexte} onPhoto={ajouterPhotoTexte} onChange={(html) => { introRef.current = html; }} minHeight={100} />
          </div>

          <div className="block mt">
            <button type="button" className="machine-section-toggle section-toggle-bar" onClick={() => setShowMachinesSection(!showMachinesSection)}>
              <span>Matériel installé ({machines.length})</span>
              <Icon name={showMachinesSection ? "chevronDown" : "chevronRight"} size={18} />
            </button>
            {showMachinesSection && (
              <div className="mt">
                {machines.map((m, i) => (
                  <CollapsibleMachineCard
                    key={m.id}
                    machine={m}
                    index={i}
                    defaultOpen
                    onChange={(next) => updateMachine(m.id, next)}
                    onRemove={() => removeMachine(m.id)}
                    removable
                  />
                ))}
                {machines.length === 0 && <p className="empty">Aucun matériel renseigné.</p>}
                <button type="button" className="btn-ghost small" onClick={addMachine}>
                  <Icon name="plus" size={14} /> Ajouter un matériel
                </button>
              </div>
            )}
          </div>

          <div className="block field-block">
            <div className="field-caption">Description</div>
            <RichTextEditor initialValue={editingReport?.descriptionLibre || ""} photos={photosTexte} onPhoto={ajouterPhotoTexte} onChange={(html) => { descriptionLibreRef.current = html; }} minHeight={160} />
          </div>

          <ChecklistsSection checklists={checklists} setChecklists={setChecklists} settings={settings} reportType="entretien" />

          <TablesSection tables={tables} checklist={allChecklistItems(checklists)} settings={settings} updateTable={updateTable} removeTable={removeTable} echangerTables={echangerTables} addTable={addTable} insertTemplateTable={insertTemplateTable} />

          <div className="block mt field-block">
            <div className="field-caption">Conclusion</div>
            <RichTextEditor initialValue={texteEnHtml(editingReport?.conclusion)} photos={photosTexte} onPhoto={ajouterPhotoTexte} onChange={(html) => { conclusionRef.current = html; }} minHeight={80} />
            <span className="hint">Le titre « Conclusion » n'apparaît dans le rapport que si ce champ est rempli.</span>
          </div>

          <div className="block mt field-block">
            <div className="field-caption">Remarques</div>
            <RichTextEditor initialValue={texteEnHtml(editingReport?.remarques)} photos={photosTexte} onPhoto={ajouterPhotoTexte} onChange={(html) => { remarquesRef.current = html; }} minHeight={80} />
            <span className="hint">Le titre « Remarques » n'apparaît dans le rapport que si ce champ est rempli.</span>
          </div>
          <div className="form-grid">
            <label>Montant HT de l'intervention (€, facultatif)
              <input type="number" step="0.01" min="0" value={montant} onChange={(e) => setMontant(e.target.value)} placeholder="Ex : 120" />
              <span className="hint montant-ttc">{montantTtcRapport(montant, tva)}</span>
            </label>
            <label>TVA applicable
              <select value={tva} onChange={(e) => setTva(e.target.value)}>
                <option value="FR_200">20 % (taux normal)</option>
                <option value="FR_100">10 % (taux intermédiaire)</option>
                <option value="FR_55">5,5 % (taux réduit)</option>
                <option value="FR_021">2,1 % (taux particulier)</option>
              </select>
            </label>
          </div>
          <span className="hint">Utilisés pour la facturation. Si la synchronisation Pennylane est activée et qu'aucun devis n'est à effectuer, la facture est créée automatiquement à l'enregistrement avec ce taux.</span>
          <label className="block">Devis à effectuer (facultatif)
            <textarea rows={2} value={devisAEffectuer} onChange={(e) => setDevisAEffectuer(e.target.value)} placeholder="Ex : remplacement pièce d'usure constatée, prévoir devis ~90 €" />
            <span className="hint">Renseigné, ce champ crée automatiquement une ligne dans l'onglet Devis → « à faire ».</span>
          </label>
        </>
      )}

      {reportType === "diagnostic" && (
        <>
          <div className="block field-block">
            <div className="field-caption">Objet</div>
            <RichTextEditor initialValue={editingReport?.intro || ""} photos={photosTexte} onPhoto={ajouterPhotoTexte} onChange={(html) => { introRef.current = html; }} minHeight={100} />
          </div>

          <div className="block mt">
            <button type="button" className="machine-section-toggle section-toggle-bar" onClick={() => setShowMachinesSection(!showMachinesSection)}>
              <span>Matériel installé ({machines.length})</span>
              <Icon name={showMachinesSection ? "chevronDown" : "chevronRight"} size={18} />
            </button>
            {showMachinesSection && (
              <div className="mt">
                {machines.map((m, i) => (
                  <CollapsibleMachineCard
                    key={m.id}
                    machine={m}
                    index={i}
                    defaultOpen
                    onChange={(next) => updateMachine(m.id, next)}
                    onRemove={() => removeMachine(m.id)}
                    removable
                  />
                ))}
                {machines.length === 0 && <p className="empty">Aucun matériel renseigné.</p>}
                <button type="button" className="btn-ghost small" onClick={addMachine}>
                  <Icon name="plus" size={14} /> Ajouter un matériel
                </button>
              </div>
            )}
          </div>

          <div className="block field-block">
            <div className="field-caption">Description</div>
            <RichTextEditor initialValue={editingReport?.description || ""} photos={photosTexte} onPhoto={ajouterPhotoTexte} onChange={(html) => { descriptionRef.current = html; }} minHeight={200} />
          </div>
          <ChecklistsSection checklists={checklists} setChecklists={setChecklists} settings={settings} reportType="diagnostic" />

          <TablesSection tables={tables} checklist={allChecklistItems(checklists)} settings={settings} updateTable={updateTable} removeTable={removeTable} echangerTables={echangerTables} addTable={addTable} insertTemplateTable={insertTemplateTable} />

          <div className="block mt field-block">
            <div className="field-caption">Conclusion</div>
            <RichTextEditor initialValue={texteEnHtml(editingReport?.conclusion)} photos={photosTexte} onPhoto={ajouterPhotoTexte} onChange={(html) => { conclusionRef.current = html; }} minHeight={80} />
            <span className="hint">Le titre « Conclusion » n'apparaît dans le rapport que si ce champ est rempli.</span>
          </div>

          <div className="block mt field-block">
            <div className="field-caption">Remarques</div>
            <RichTextEditor initialValue={texteEnHtml(editingReport?.remarques)} photos={photosTexte} onPhoto={ajouterPhotoTexte} onChange={(html) => { remarquesRef.current = html; }} minHeight={80} />
            <span className="hint">Le titre « Remarques » n'apparaît dans le rapport que si ce champ est rempli.</span>
          </div>

          <label className="block">Pièces utilisées
            <input value={pieces} onChange={(e) => setPieces(e.target.value)} placeholder="Ex : raccord flare 1/4 pouce" />
          </label>
          <label className="check-inline">
            <input type="checkbox" checked={facturable} onChange={(e) => setFacturable(e.target.checked)} /> Intervention facturable
          </label>
          {facturable && (
            <>
              <div className="form-grid">
                <label>Montant HT de l'intervention (€, facultatif)
                  <input type="number" step="0.01" min="0" value={montant} onChange={(e) => setMontant(e.target.value)} placeholder="Ex : 90" />
                </label>
                <label>TVA applicable
                  <select value={tva} onChange={(e) => setTva(e.target.value)}>
                    <option value="FR_200">20 % (taux normal)</option>
                    <option value="FR_100">10 % (taux intermédiaire)</option>
                    <option value="FR_55">5,5 % (taux réduit)</option>
                    <option value="FR_021">2,1 % (taux particulier)</option>
                  </select>
                </label>
              </div>
              <span className="hint">Utilisés pour la facturation. Si la synchronisation Pennylane est activée et qu'aucun devis n'est à effectuer, la facture est créée automatiquement à l'enregistrement avec ce taux.</span>
            </>
          )}

          <label className="block">Devis à effectuer pour la réparation
            <textarea rows={2} value={devisAEffectuer} onChange={(e) => setDevisAEffectuer(e.target.value)} placeholder="Ex : remplacement compresseur, prévoir devis ~450 €" />
            <span className="hint">Renseigné, ce champ crée automatiquement une ligne dans l'onglet Devis → « à faire ».</span>
          </label>
        </>
      )}

      <div className="block mt field-block">
        <div className="field-caption">Photos</div>
        <button type="button" className="photo-upload" onClick={() => fileRef.current && fileRef.current.click()} disabled={photosEnCours}>
          <Icon name="photo" /> {photosEnCours ? "Ajout en cours..." : "Ajouter des photos"}
        </button>
        <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={handlePhotos} />
        {photosErreur && (
          <div className="entretien-annuel-badge late">
            <Icon name="alert" size={14} /> {photosErreur}
          </div>
        )}
        {photos.length > 0 && (
          <div className="photo-strip">
            {photos.map((src, i) => (
              <div key={i} className="photo-vignette">
                <ImageStockee src={src} alt={"Photo " + (i + 1)} />
                <button type="button" className="icon-btn" onClick={() => retirerPhoto(i)} title="Retirer cette photo">
                  <Icon name="trash" size={13} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <FluidesDuRapport
        value={fluides}
        onChange={setFluides}
        bouteilles={bouteilles}
        mouvements={mouvementsFluide}
        rapportId={isEditing ? editingReport.id : null}
        fluideDefaut={fluidesDuClient(ficheClient)[0]?.fluide?.trim()}
      />

      <div className="block mt">
        <label>Signatures</label>
        <div className="signatures-edit">
          <SignaturePad label="Signature du technicien" value={signatureTech} onChange={setSignatureTech} />
          <div className="sig-client-bloc">
            {clientAbsent ? (
              <div className="signature-block sig-pad-absent">
                <div className="signature-label">Signature du client</div>
                <div className="sig-absent">CLIENT ABSENT</div>
              </div>
            ) : (
              <SignaturePad label="Signature du client" value={signatureClient} onChange={setSignatureClient} />
            )}
            <label className="check-inline sig-absent-case">
              <input type="checkbox" checked={clientAbsent} onChange={(e) => setClientAbsent(e.target.checked)} />
              Client absent
            </label>
          </div>
        </div>
      </div>

      <label className="check-inline mt">
        <input type="checkbox" checked={marquerEffectue} onChange={(e) => setMarquerEffectue(e.target.checked)} />
        Marquer cette intervention comme effectuée
        {" "}
        <span className="hint">
          {editingReport?.planningTaskId || prefillPlanningTaskId
            ? "— coche aussi la tâche correspondante dans le Planning."
            : ""}
        </span>
      </label>

      {verifClient && (
        <div className="verif-client" role="alert">
          <div className="verif-client-titre"><Icon name="alert" size={16} /> Aucune fiche client « {verifClient.saisi} »</div>
          {verifClient.suggestions.length > 0 ? (
            <>
              <p>Tu voulais dire :</p>
              <div className="verif-client-choix">
                {verifClient.suggestions.map((c) => (
                  <button key={c.id || c.nom} type="button" className="btn-primary small" onClick={() => enregistrerAvec(c.nom)}>
                    {libelleClient(c)}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <p>Sans fiche, le rapport n'apparaîtra dans aucun historique et la facture partira sans adresse.</p>
          )}
          <div className="verif-client-choix">
            <button type="button" className="btn-ghost small" onClick={() => setVerifClient(null)}>Corriger le client</button>
            <button type="button" className="btn-ghost small" onClick={() => { setVerifClient(null); onSubmit(buildReport()); }}>Enregistrer quand même</button>
          </div>
        </div>
      )}

      <div className="form-actions">
        <button className="btn-ghost" onClick={onCancel}>Annuler</button>
        <button className="btn-ghost" onClick={preview}><Icon name="download" size={14} /> Aperçu PDF</button>
        <button className="btn-primary" onClick={submit} disabled={!client.trim()} title={!client.trim() ? "Choisissez d'abord un client" : ""}>{isEditing ? "Enregistrer les modifications" : "Enregistrer le rapport"}</button>
      </div>
    </div>
  );
}

/* ---------- Clients ---------- */
/* ---------- Bloc matériel (affichage, fiche client) ---------- */
function MachineBlock({ machine }) {
  const extUnits = normalizeUnits(machine.exterieur);
  const intUnits = normalizeUnits(machine.interieur);

  return (
    <div className="machine-block">
      <div className="machine-title">{machine.type} <span className="machine-date">— installée {machine.date}</span></div>
      <table className="mini-table">
        <thead><tr><th></th><th>Marque</th><th>Modèle</th><th>N° série</th></tr></thead>
        <tbody>
          {extUnits.map((u, idx) => (
            <tr key={"e" + idx}><td>Groupe extérieur{extUnits.length > 1 ? ` ${idx + 1}` : ""}</td><td>{u.marque}</td><td>{u.modele}</td><td>{u.serie}</td></tr>
          ))}
          {intUnits.map((u, idx) => (
            <tr key={"i" + idx}><td>Unité intérieure{intUnits.length > 1 ? ` ${idx + 1}` : ""}</td><td>{u.marque}</td><td>{u.modele}</td><td>{u.serie}</td></tr>
          ))}
        </tbody>
      </table>
      {extUnits.some((u) => (u.fluide || "").trim() || (u.quantiteFluide || "").toString().trim()) && (
        <div className="charge-fluide">
          {extUnits.map((u, idx) => {
            const fluide = (u.fluide || "").trim();
            const quantite = (u.quantiteFluide || "").toString().trim();
            if (!fluide && !quantite) return null;
            return (
              <div key={"f" + idx}>
                <strong>Charge en fluide{extUnits.length > 1 ? ` (groupe ${idx + 1})` : ""} :</strong>{" "}
                {[fluide, quantite ? quantite.replace(".", ",") + " kg" : ""].filter(Boolean).join(" — ")}
              </div>
            );
          })}
        </div>
      )}
      {(extUnits.some((u) => u.photo) || intUnits.some((u) => u.photo)) && (
        <div className="machine-photos">
          {extUnits.map((u, idx) => u.photo && (
            <div key={"pe" + idx} className="machine-photo-item">
              <ImageStockee src={u.photo} alt="Groupe extérieur" />
              <span>Groupe extérieur{extUnits.length > 1 ? ` ${idx + 1}` : ""}</span>
            </div>
          ))}
          {intUnits.map((u, idx) => u.photo && (
            <div key={"pi" + idx} className="machine-photo-item">
              <ImageStockee src={u.photo} alt="Unité intérieure" />
              <span>Unité intérieure{intUnits.length > 1 ? ` ${idx + 1}` : ""}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Clients({ fichesDaikin = [], clients, showForm, setShowForm, onAdd, onUpdate, onDelete, reports, devisAFaire, devisEnCours, facturation, onOpenReport, onNavigate, focusClient, onDeleteFacturation, onImpayer, settings }) {
  const [recherche, setRecherche] = useState("");

  // Tri alphabétique sur le libellé réellement affiché — la raison sociale pour
  // un professionnel, le nom sinon. Trier sur le nom du contact donnait une
  // liste qui paraissait en désordre, puisque ce n'est pas ce qu'on lit.
  const clientsTries = [...clients].sort((a, b) =>
    libelleClient(a).localeCompare(libelleClient(b), "fr", { sensitivity: "base" })
  );

  // Filtre par contrat : « Sous contrat » / « Sans contrat » (null = tous).
  const [filtreContrat, setFiltreContrat] = useState(null);
  const clientsSousContrat = clients.filter(aUnContrat);
  const nbSansContrat = clients.length - clientsSousContrat.length;
  const clientsFiltres = filtreContrat === "sous"
    ? clientsTries.filter(aUnContrat)
    : filtreContrat === "sans"
    ? clientsTries.filter((c) => !aUnContrat(c))
    : clientsTries;

  const sansAccent = (t) => (t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const termeRecherche = sansAccent(recherche).trim();
  const clientsAffiches = termeRecherche
    ? clientsFiltres.filter((c) =>
        [c.nom, c.raisonSociale, c.adresse, c.tel, c.email].some((champ) =>
          sansAccent(champ).includes(termeRecherche)
        )
      )
    : clientsFiltres;
  // Aucun client ouvert à l'arrivée sur l'onglet : avant, le premier client
  // enregistré (SOCH) s'affichait d'office, même pendant une recherche.
  const [selected, setSelected] = useState(null);
  const [editingClient, setEditingClient] = useState(null);
  const [showContract, setShowContract] = useState(null); // contrat affiché
  const [showMap, setShowMap] = useState(false);
  const [showMachines, setShowMachines] = useState(false);
  // La fiche est repliée par défaut : sur téléphone, l'historique reste ainsi
  // accessible sans faire défiler tout le détail du client.
  const [ficheOuverte, setFicheOuverte] = useState(false);
  // Aucun client affiché tant qu'aucun n'est sélectionné (cas d'une création
  // en cours) : on ne retombe donc plus systématiquement sur le premier.
  // Pendant une recherche, la fiche ouverte disparaît si ce client ne fait pas
  // partie des résultats : on ne voit que ce qu'on cherche.
  const client = selected && ((!termeRecherche && !filtreContrat) || clientsAffiches.some((c) => c.id === selected))
    ? clients.find((c) => c.id === selected)
    : null;

  const ficheRef = useRef(null);
  const premierAffichage = useRef(true);

  const openNew = () => { setEditingClient(null); setSelected(null); setShowForm(true); };
  const openEdit = (c) => { setEditingClient(c); setShowForm(true); };
  const closeForm = () => { setShowForm(false); setEditingClient(null); };

  useEffect(() => {
    setShowContract(null);
    setFicheOuverte(false);
    setShowMachines(false);
  }, [selected]);

  // La fiche s'affiche sous la liste : on y amène la page automatiquement, pour
  // ne pas avoir à faire défiler à la main sur téléphone. On ne le fait pas au
  // tout premier affichage de l'onglet, qui ne résulte d'aucun clic.
  useEffect(() => {
    if (premierAffichage.current) { premierAffichage.current = false; return; }
    if (selected && !showForm && ficheRef.current) {
      ficheRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);


  useEffect(() => {
    if (focusClient) {
      const match = clients.find((c) => c.nom === focusClient.name);
      if (match) {
        setSelected(match.id);
        setShowForm(false);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusClient]);

  return (
    <div>
      <header className="page-head row-between">
        <div>
          <h1>Fichier clients</h1>
          <p>{clients.length} clients enregistrés</p>
        </div>
        <div className="header-actions">
          <button className="btn-ghost" onClick={() => setShowMap(!showMap)}>
            <Icon name="calendar" size={16} /> {showMap ? "Masquer la carte" : "Voir la carte des secteurs"}
          </button>
          <button className="btn-primary" onClick={() => (showForm ? closeForm() : openNew())}>
            <Icon name="plus" size={16} /> Nouveau client
          </button>
        </div>
      </header>

      {showMap && <ClientsMap clients={clients} onUpdateClient={onUpdate} onOpenClient={(nom) => { const c = clients.find((cl) => cl.nom === nom); if (c) { setSelected(c.id); setShowMap(false); } }} entrepriseNom={settings?.entreprise?.nom} entrepriseAdresse={[settings?.entreprise?.adresse, settings?.entreprise?.codePostalVille].filter(Boolean).join(", ")} />}

      <div className="filtres-contrat">
        {[
          [null, "tous", clients.length, "Tous les clients"],
          ["sous", "sous", clientsSousContrat.length, "Sous contrat de maintenance"],
          ["sans", "sans", nbSansContrat, "Sans contrat de maintenance"],
        ].map(([valeur, classe, nombre, libelle]) => (
          <button key={classe} type="button" className={"filtre-contrat " + classe + (filtreContrat === valeur ? " actif" : "")} onClick={() => setFiltreContrat(valeur)} aria-pressed={filtreContrat === valeur}>
            <span className="filtre-contrat-nombre">{nombre}</span>
            <strong className="filtre-contrat-libelle">{libelle}</strong>
          </button>
        ))}
      </div>

      <section className="card">
        <div className="recherche-client">
          <input
            value={recherche}
            onChange={(e) => setRecherche(e.target.value)}
            placeholder="Rechercher un client : nom, raison sociale, ville, téléphone..."
          />
          {recherche && (
            <button type="button" className="icon-btn" onClick={() => setRecherche("")} title="Effacer la recherche">
              <Icon name="close" size={15} />
            </button>
          )}
        </div>
        {termeRecherche && (
          <p className="hint">
            {clientsAffiches.length} client{clientsAffiches.length > 1 ? "s" : ""} sur {clientsFiltres.length}
          </p>
        )}
        <ul className="list">
          {clientsAffiches.length === 0 && <li className="empty">{termeRecherche ? "Aucun client ne correspond à cette recherche." : filtreContrat === "sous" ? "Aucun client sous contrat." : "Aucun client sans contrat."}</li>}
          {clientsAffiches.map((c) => (
            <li
              key={c.id}
              className={"row clickable" + (client?.id === c.id ? " selected" : "")}
              onClick={() => { setSelected(c.id); closeForm(); }}
            >
              <div>
                <div className="row-title">
                  {libelleClient(c)}
                  {(() => {
                    const statut = getEntretienStatus(c, reports);
                    if (!statut) return null;
                    if (statut.moisNonDefini) {
                      return <span className="contrat-dot neutral" title="Mois d'entretien contractuel non renseigné" />;
                    }
                    // Vert : contrat à jour (entretien fait, ou pas encore à
                    // faire) ; orange : à programmer ; rouge : en retard.
                    const classe = statut.isOverdue ? "late" : statut.isUrgent ? "todo" : "ok";
                    const titre = statut.doneThisYear
                      ? `Entretien ${statut.annee} effectué`
                      : statut.isOverdue
                      ? `Entretien ${statut.annee} en retard !`
                      : statut.isUrgent
                      ? `Entretien ${statut.annee} à faire`
                      : `Contrat à jour · prochain entretien : ${statut.dueDate.toLocaleDateString("fr-FR", { month: "long" })} ${statut.annee}`;
                    return <span className={"contrat-dot " + classe} title={titre} />;
                  })()}
                </div>
                <div className="row-sub">{c.raisonSociale ? c.nom + " · " : ""}{c.machines.length} matériel(s) installé{c.machines.length > 1 ? "s" : ""}</div>
              </div>
            </li>
          ))}
        </ul>
      </section>

      {client && !showForm && (
        <div ref={ficheRef} className="fiche-ancre">
          <ClientFiche
            client={client}
            reports={reports}
            ouverte={ficheOuverte}
            onToggle={() => setFicheOuverte((v) => !v)}
            showMachines={showMachines}
            setShowMachines={setShowMachines}
            onEdit={() => { setFicheOuverte(false); openEdit(client); }}
            onDelete={() => onDelete(client)}
            onShowContract={(k) => setShowContract(k)}
          />
        </div>
      )}

      {client && (
        <ClientHistory client={client} fichesDaikin={fichesDaikin} settings={settings} reports={reports} devisAFaire={devisAFaire} devisEnCours={devisEnCours} facturation={facturation} onOpenReport={onOpenReport} onNavigate={onNavigate} onDeleteFacturation={onDeleteFacturation} onImpayer={onImpayer} />
      )}

      {showForm && (
        <Fenetre
          formulaire
          icone="users"
          titre={editingClient ? `Modifier — ${libelleClient(editingClient)}` : "Nouveau client"}
          onClose={closeForm}
        >
          <ClientForm
            key={editingClient ? editingClient.id : "new"}
            editingClient={editingClient}
            settings={settings}
            onCancel={closeForm}
            onSubmit={(c) => { editingClient ? onUpdate(c) : onAdd(c); closeForm(); setSelected(c.id); }}
          />
        </Fenetre>
      )}

      {showContract?.data && (
        <PdfFileModal
          base64={showContract.data}
          filename={showContract.nom || "contrat.pdf"}
          title={"Contrat — " + (client?.nom || "")}
          onClose={() => setShowContract(null)}
        />
      )}
    </div>
  );
}

/* ---------- Fiche client complète, en lecture seule ----------
   Affiche toutes les informations enregistrées sur le client sans aucun champ
   modifiable : toute modification passe par le bouton « Modifier », qui ouvre
   le formulaire, puis par l'enregistrement de celui-ci. */

const NOMS_MOIS = ["Janvier", "Février", "Mars", "Avril", "Mai", "Juin", "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre"];

function nomDuMois(numero) {
  const n = parseInt(numero, 10);
  if (!n || n < 1 || n > 12) return "";
  return NOMS_MOIS[n - 1];
}

function FicheLigne({ label, value }) {
  return (
    <div className="fiche-item">
      <div className="fiche-label">{label}</div>
      <div className={"fiche-value" + (value ? "" : " vide")}>{value || "Non renseigné"}</div>
    </div>
  );
}

/* ---------- Fenêtre (fiche client, rapport) ----------
   Même présentation que la fenêtre du contrat : posée au-dessus de la page,
   fermée par « Fermer » ou en touchant le fond. Rendue à la racine de la page
   pour échapper au verre dépoli des cartes. */
function Fenetre({ titre, sousTitre, icone = "report", onClose, children, actions, formulaire = false }) {
  // En mode formulaire, toucher le fond ou appuyer sur Échap ne ferme rien :
  // une saisie en cours (photos, signatures…) ne doit pas se perdre par erreur.
  // « Annuler » demande confirmation avant d'abandonner.
  const [confirmerAbandon, setConfirmerAbandon] = useState(false);
  const fondRef = useRef(null);
  const fermerRef = useRef(onClose);
  fermerRef.current = onClose;
  useEffect(() => {
    // La page derrière ne défile plus tant que la fenêtre est ouverte.
    const avant = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    // Échap ferme seulement la fenêtre du dessus (ex. le contrat ouvert depuis la fiche).
    const echap = (e) => {
      if (e.key !== "Escape" || formulaire) return;
      const fonds = document.querySelectorAll(".pdf-modal-overlay");
      if (fonds[fonds.length - 1] === fondRef.current) fermerRef.current();
    };
    window.addEventListener("keydown", echap);
    return () => { document.body.style.overflow = avant; window.removeEventListener("keydown", echap); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return createPortal(
    <div className="pdf-modal-overlay" ref={fondRef} onClick={formulaire ? undefined : onClose}>
      <div className={"pdf-modal-box fenetre-box" + (formulaire ? " fenetre-formulaire" : "")} onClick={(e) => e.stopPropagation()}>
        <div className="pdf-modal-toolbar">
          <span className="pdf-modal-title fenetre-titre">
            <Icon name={icone} size={16} />
            <span>
              {titre}
              {sousTitre && <span className="fenetre-sous-titre">{sousTitre}</span>}
            </span>
          </span>
          {!formulaire ? (
            <button type="button" className="btn-ghost small" onClick={onClose}>Fermer</button>
          ) : confirmerAbandon ? (
            <span className="fenetre-abandon">
              <button type="button" className="btn-small btn-danger-solid" onClick={onClose}>Abandonner</button>
              <button type="button" className="btn-ghost small" onClick={() => setConfirmerAbandon(false)}>Continuer</button>
            </span>
          ) : (
            <button type="button" className="btn-ghost small" onClick={() => setConfirmerAbandon(true)}>Annuler</button>
          )}
        </div>
        {confirmerAbandon && <div className="fenetre-avertissement">Abandonner la saisie ? Ce qui n'est pas enregistré sera perdu.</div>}
        {actions && <div className="fenetre-actions">{actions}</div>}
        <div className="fenetre-corps">{children}</div>
      </div>
    </div>,
    document.body
  );
}

function ClientFiche({ client, reports, ouverte, onToggle, showMachines, setShowMachines, onEdit, onDelete, onShowContract }) {
  const estProfessionnel =
    typeof client.professionnel === "boolean"
      ? client.professionnel
      : !!(client.raisonSociale || client.siren || client.tva);

  return (
    <section className="card">
      <button type="button" className="machine-section-toggle fiche-bandeau" onClick={onToggle}>
        <span>
          <span className="fiche-bandeau-nom">{libelleClient(client)}</span>
          {client.raisonSociale && <span className="fiche-bandeau-contact">{client.nom}</span>}
        </span>
        <Icon name="chevronRight" size={18} />
      </button>

      <p className="hint">Touchez le nom pour ouvrir la fiche complète.</p>

      {ouverte && (
      <Fenetre
        titre={libelleClient(client)}
        sousTitre={client.raisonSociale ? client.nom : ""}
        icone="users"
        onClose={onToggle}
        actions={
          <div className="client-detail-actions">
            {contratsDe(client).length === 1 && (
              <button className="btn-ghost small btn-contrat" onClick={() => onShowContract(contratsDe(client)[0])}>
                <Icon name="report" size={14} /> Contrat
              </button>
            )}
            {contratsDe(client).length > 1 && (
              <button className="btn-ghost small btn-contrat" onClick={() => document.getElementById("fiche-contrats-" + client.id)?.scrollIntoView({ behavior: "smooth", block: "center" })}>
                <Icon name="report" size={14} /> Contrats ({contratsDe(client).length})
              </button>
            )}
            <button className="btn-ghost small" onClick={onEdit}>
              <Icon name="edit" size={14} /> Modifier
            </button>
            <DeleteButton onConfirm={onDelete} />
          </div>
        }
      >

      {(() => {
        const statut = getEntretienStatus(client, reports);
        if (!statut) return null;
        if (statut.moisNonDefini) {
          return (
            <div className="entretien-annuel-badge neutral">
              <Icon name="calendar" size={14} /> Mois de l'entretien contractuel non renseigné — à définir dans « Modifier »
            </div>
          );
        }
        if (statut.doneThisYear) {
          return (
            <div className="entretien-annuel-badge ok">
              <Icon name="check" size={14} /> Entretien {statut.annee} effectué le {statut.rapportAnnee.date}
            </div>
          );
        }
        if (statut.isOverdue) {
          return (
            <div className="entretien-annuel-badge late">
              <Icon name="alert" size={14} /> Entretien {statut.annee} en retard !{statut.dueDate ? ` (échéance ${statut.dueDate.toLocaleDateString("fr-FR", { month: "long" })})` : ""}
            </div>
          );
        }
        if (statut.isUrgent) {
          return (
            <div className="entretien-annuel-badge todo">
              <Icon name="alert" size={14} /> Entretien {statut.annee} à faire{statut.dueDate ? ` (échéance ${statut.dueDate.toLocaleDateString("fr-FR", { month: "long" })})` : ""}
            </div>
          );
        }
        return (
          <div className="entretien-annuel-badge neutral">
            <Icon name="calendar" size={14} /> Prochain entretien prévu en {statut.dueDate.toLocaleDateString("fr-FR", { month: "long" })} {statut.annee}
          </div>
        );
      })()}

      <div className="fiche-grid">
        <FicheLigne label="Nom et prénom" value={client.nom} />
        <FicheLigne label="Type de client" value={estProfessionnel ? "Professionnel" : "Particulier"} />
        {estProfessionnel && <FicheLigne label="Raison sociale" value={client.raisonSociale} />}
        {estProfessionnel && <FicheLigne label="SIREN" value={client.siren} />}
        {estProfessionnel && <FicheLigne label="N° de TVA intracommunautaire" value={client.tva} />}
        <div className="fiche-item">
          <div className="fiche-label">Téléphone</div>
          {client.tel
            ? <TelephoneLien numero={client.tel} className="fiche-value" />
            : <div className="fiche-value vide">Non renseigné</div>}
        </div>
        <FicheLigne label="Email" value={client.email} />
        <div className="fiche-item">
          <div className="fiche-label">Adresse</div>
          {client.adresse
            ? <AdresseLien adresse={client.adresse} className="fiche-value" />
            : <div className="fiche-value vide">Non renseigné</div>}
        </div>
        <FicheLigne label="Mois de l'entretien contractuel" value={nomDuMois(client.moisEcheance)} />
        {contratsDe(client).length <= 1 ? (
          <FicheLigne label="Contrat de maintenance" value={contratsDe(client)[0] ? (contratsDe(client)[0].nom || "Contrat enregistré") : ""} />
        ) : (
          <div className="fiche-item fiche-item-large" id={"fiche-contrats-" + client.id}>
            <div className="fiche-label">Contrats de maintenance ({contratsDe(client).length})</div>
            <div className="fiche-contrats">
              {contratsDe(client).map((k) => (
                <button type="button" key={k.id} className="fiche-contrat" onClick={() => onShowContract(k)}>
                  <Icon name="report" size={14} /> <span>{libelleContrat(k)}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      <button type="button" className="machine-section-toggle" onClick={() => setShowMachines(!showMachines)}>
        <h4 className="mt">Matériel installé ({client.machines.length})</h4>
        <Icon name={showMachines ? "chevronDown" : "chevronRight"} size={18} />
      </button>
      {showMachines && client.machines.length === 0 && <p className="empty">Aucun matériel enregistré pour ce client.</p>}
      {showMachines && client.machines.map((m, i) => <MachineBlock key={i} machine={m} />)}
      </Fenetre>
      )}
    </section>
  );
}

/* Fiches Daikin d'un client : reliées par son identifiant (fiches récentes)
   ou, à défaut, par son nom. */
const fichesDaikinDuClient = (fiches, client) => (fiches || [])
  .filter((f) => (f.clientId && f.clientId === client.id) || (!f.clientId && f.client && (f.client === client.nom || f.client === libelleClient(client))))
  .sort((a, b) => (b.majLe || 0) - (a.majLe || 0));

function ClientHistory({ client, fichesDaikin, settings, reports, devisAFaire, devisEnCours, facturation, onOpenReport, onNavigate, onDeleteFacturation, onImpayer }) {
  const clientReports = reports.filter((r) => r.client === client.nom);
  const clientDevisAFaire = devisAFaire.filter((d) => d.client === client.nom);
  const clientDevisEnCours = devisEnCours.filter((d) => d.client === client.nom);
  const clientFacturation = facturation.filter((f) => f.client === client.nom);
  const hasDevis = clientDevisAFaire.length > 0 || clientDevisEnCours.length > 0;
  const clientFichesDaikin = fichesDaikinDuClient(fichesDaikin, client);
  const [apercuDaikin, setApercuDaikin] = useState(null);
  const hasHistory = clientReports.length > 0 || hasDevis || clientFacturation.length > 0 || clientFichesDaikin.length > 0;

  return (
    <section className="card">
      <h3>Historique — {libelleClient(client)}</h3>
      {!hasHistory && <p className="empty">Aucun historique pour ce client.</p>}

      {clientFichesDaikin.length > 0 && (
        <>
          <h4 className="mt">Fiches Daikin ({clientFichesDaikin.length})</h4>
          <ul className="list">
            {clientFichesDaikin.map((f) => (
              <li key={f.id} className="row clickable" onClick={() => setApercuDaikin(buildDaikinHtml(f, settings))} title="Voir le PDF">
                <div>
                  <div className="row-title">{f.titre}</div>
                  <div className="row-sub">{f.numero ? "N° " + f.numero + " · " : ""}{f.date}</div>
                </div>
                <span className="pill pill-muted">PDF</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {apercuDaikin && <PdfPreviewModal html={apercuDaikin} onClose={() => setApercuDaikin(null)} />}

      {clientReports.length > 0 && (
        <>
          <h4 className="mt">Rapports d'intervention</h4>
          <ul className="list">
            {clientReports.map((r) => (
              <li key={r.id} className="row clickable" onClick={() => onOpenReport(r.id)} title="Ouvrir le rapport">
                <div>
                  <div className="row-title">{labelType(r.type)}</div>
                  <div className="row-sub">{r.installation} · {r.date}</div>
                </div>
                <span className={"pill " + typePillClass(r.type)}>{shortType(r.type)}</span>
              </li>
            ))}
          </ul>
        </>
      )}

      {hasDevis && (
        <>
          <h4 className="mt">Devis</h4>
          <ul className="list">
            {clientDevisAFaire.map((d) => (
              <li key={d.id} className="row clickable" onClick={() => onNavigate("devis")} title="Ouvrir dans l'onglet Devis">
                <div>
                  <div className="row-title">{d.origine}</div>
                  <div className="row-sub">Devis à créer</div>
                </div>
                <span className="pill pill-muted">À faire</span>
              </li>
            ))}
            {clientDevisEnCours.map((d) => (
              <li key={d.id} className="row clickable" onClick={() => onNavigate("devis")} title="Ouvrir dans l'onglet Devis">
                <div>
                  <div className="row-title">{d.montant}</div>
                  <div className="row-sub">Envoyé le {d.envoye}</div>
                </div>
                {d.statut === "relance_faite" ? (
                  <span className="pill pill-ok">Relancé</span>
                ) : (
                  <span className={"pill " + (d.statut === "a_relancer" ? "pill-alert" : "pill-warm")}>
                    {d.statut === "a_relancer" ? "À relancer" : "Bientôt"}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      {clientFacturation.length > 0 && (
        <>
          <h4 className="mt">Facturation</h4>
          <ul className="list">
            {clientFacturation.map((f) => (
              <li key={f.id} className="row clickable" onClick={() => onNavigate("facturation")} title="Ouvrir dans l'onglet Facturation">
                <div>
                  <div className="row-title">{f.intervention}</div>
                  <div className="row-sub">{f.montant}</div>
                </div>
                <div className="row-actions">
                  {!f.facture ? (
                    <span className="pill pill-muted">À facturer</span>
                  ) : f.payee ? (
                    <PastillePayee onImpayer={onImpayer ? () => onImpayer(f.id) : null} />
                  ) : (
                    <span className="pill pill-alert">Impayée</span>
                  )}
                  <span className="row-delete-hover" onClick={(e) => e.stopPropagation()}><DeleteButton onConfirm={() => onDeleteFacturation(f.id)} label="" /></span>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}


/* ---------- Signature d'un PDF reçu par e-mail ----------
   L'assistant propose de signer un document joint à un mail (CERFA…) : on
   affiche toutes les pages, le tampon + la signature (Paramètres) est posé à
   l'emplacement prévu (case installateur du CERFA 15498) ou en bas à droite,
   l'utilisateur peut le déplacer, puis le document COMPLET signé part en
   réponse au mail. Une copie est rangée dans le dossier OneDrive du client. */
const GABARITS_SIGNATURE = {
  // Points PDF, origine en haut à gauche (A4 : 595 × 842).
  cerfa_15498: { tampon: { x: 250, y: 752, largeur: 130 }, nom: { x: 302, y: 741, taille: 9 } },
};
const base64VersOctets = (b64) => { const bin = atob(String(b64 || "").replace(/^data:[^,]*,/, "")); const o = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) o[i] = bin.charCodeAt(i); return o; };
const octetsVersBase64 = (o) => { let bin = ""; for (let i = 0; i < o.length; i += 0x8000) bin += String.fromCharCode.apply(null, o.subarray(i, i + 0x8000)); return btoa(bin); };

async function chargerPdfJs() {
  const pdfjs = await import("pdfjs-dist/build/pdf");
  const worker = (await import("pdfjs-dist/build/pdf.worker.min.js?url")).default;
  pdfjs.GlobalWorkerOptions.workerSrc = worker;
  return pdfjs;
}

/* Tampon + signature : photo prise sur papier blanc, le fond devient
   transparent (correction de l'éclairage inégal), cadré au plus juste. Une
   image déjà transparente (PNG détouré) est gardée telle quelle. */
async function detourerTampon(fichier) {
  const url = URL.createObjectURL(fichier);
  try {
    const img = await new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = ko; i.src = url; });
    const echelle = Math.min(1, 900 / Math.max(img.naturalWidth, img.naturalHeight));
    const L = Math.round(img.naturalWidth * echelle), H = Math.round(img.naturalHeight * echelle);
    const c = document.createElement("canvas"); c.width = L; c.height = H;
    const ctx = c.getContext("2d"); ctx.drawImage(img, 0, 0, L, H);
    const donnees = ctx.getImageData(0, 0, L, H); const px = donnees.data;
    let dejaTransparent = false;
    for (let i = 3; i < px.length; i += 4 * 97) if (px[i] < 250) { dejaTransparent = true; break; }
    if (!dejaTransparent) {
      // Fond estimé : image réduite puis agrandie (flou large).
      const f = document.createElement("canvas"); const fl = Math.max(8, Math.round(L / 24)), fh = Math.max(8, Math.round(H / 24));
      f.width = fl; f.height = fh; const fctx = f.getContext("2d"); fctx.imageSmoothingQuality = "high"; fctx.drawImage(c, 0, 0, fl, fh);
      const g = document.createElement("canvas"); g.width = L; g.height = H; const gctx = g.getContext("2d"); gctx.imageSmoothingQuality = "high"; gctx.drawImage(f, 0, 0, L, H);
      const fond = gctx.getImageData(0, 0, L, H).data;
      for (let i = 0; i < px.length; i += 4) {
        const lum = 0.3 * px[i] + 0.59 * px[i + 1] + 0.11 * px[i + 2];
        const lf = Math.max(1, 0.3 * fond[i] + 0.59 * fond[i + 1] + 0.11 * fond[i + 2]);
        const r = Math.min(1, lum / lf);
        let a = Math.max(0, Math.min(1, (0.82 - r) / 0.45)); if (a < 0.08) a = 0;
        px[i] = 20; px[i + 1] = 22; px[i + 2] = 30; px[i + 3] = Math.round(a * 255);
      }
      ctx.putImageData(donnees, 0, 0);
    }
    // Cadrage sur l'encre.
    const d2 = ctx.getImageData(0, 0, L, H).data; let x0 = L, y0 = H, x1 = 0, y1 = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < L; x++) if (d2[(y * L + x) * 4 + 3] > 40) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    if (x1 <= x0 || y1 <= y0) throw new Error("Aucune signature trouvée sur la photo.");
    const m = 6; const out = document.createElement("canvas");
    out.width = Math.min(L, x1 - x0 + 2 * m); out.height = Math.min(H, y1 - y0 + 2 * m);
    out.getContext("2d").drawImage(c, Math.max(0, x0 - m), Math.max(0, y0 - m), out.width, out.height, 0, 0, out.width, out.height);
    return out.toDataURL("image/png");
  } finally { URL.revokeObjectURL(url); }
}

function TamponField({ value, onChange }) {
  const ref = useRef(null);
  const [erreur, setErreur] = useState("");
  const [enCours, setEnCours] = useState(false);
  const choisir = async (e) => {
    const f = e.target.files && e.target.files[0]; e.target.value = "";
    if (!f) return;
    setErreur(""); setEnCours(true);
    try { onChange(await detourerTampon(f)); } catch (err) { setErreur(String(err?.message || err)); } finally { setEnCours(false); }
  };
  return (
    <div className="single-photo-field">
      <div className="signature-label">Tampon et signature (pour signer les documents)</div>
      {value ? (
        <div className="tampon-apercu">
          <img src={value} alt="Tampon et signature" />
          <div className="tampon-boutons">
            <button type="button" className="btn-ghost small" onClick={() => ref.current?.click()}>Changer</button>
            <button type="button" className="icon-btn" title="Retirer" onClick={() => onChange("")}><Icon name="trash" size={14} /></button>
          </div>
        </div>
      ) : (
        <button type="button" className="photo-upload" onClick={() => ref.current?.click()} disabled={enCours}>
          <Icon name="photo" size={16} /> {enCours ? "Détourage…" : "Photo du tampon et de la signature"}
        </button>
      )}
      <input ref={ref} type="file" accept="image/*" hidden onChange={choisir} />
      <span className="hint">Tamponne et signe une feuille blanche, puis prends-la en photo bien à plat : le fond blanc est retiré tout seul.</span>
      {erreur && <div className="error">{erreur}</div>}
    </div>
  );
}

function SignerDocument({ action, settings, onFermer, onTermine }) {
  const item = action.item || {};
  const tampon = settings?.entreprise?.tampon || "";
  const gabarit = GABARITS_SIGNATURE[item.modele] || null;
  const [etat, setEtat] = useState({ chargement: true, erreur: "" });
  const [pages, setPages] = useState([]); // { largeur, hauteur, image }
  const [poses, setPoses] = useState([]); // par page : { actif, x, y }
  const [largeurTampon, setLargeurTampon] = useState(gabarit ? gabarit.tampon.largeur : 150);
  const [ratio, setRatio] = useState(0.5);
  const [nom, setNom] = useState(settings?.technicien?.nom || "");
  const [mail, setMail] = useState({ a: item.a || "", objet: item.objet || "", corps: item.corps || "" });
  const [envoi, setEnvoi] = useState(null); // null | "signature" | "envoi" | "rangement" | "fini"
  const [erreurEnvoi, setErreurEnvoi] = useState("");
  const [pdfSigne, setPdfSigne] = useState(null);
  const octets = useRef(null);
  const glisse = useRef(null);

  useEffect(() => {
    if (!tampon) return;
    const i = new Image(); i.onload = () => setRatio(i.naturalHeight / i.naturalWidth); i.src = tampon;
  }, [tampon]);

  useEffect(() => {
    let annule = false;
    (async () => {
      try {
        const r = await appelerAssistantCorps({ piece_jointe: { email_id: item.email_id, piece_jointe_id: item.piece_jointe_id } });
        octets.current = base64VersOctets(r.contenu);
        const pdfjs = await chargerPdfJs();
        const doc = await pdfjs.getDocument({ data: octets.current.slice() }).promise;
        const liste = [];
        for (let n = 1; n <= doc.numPages; n++) {
          const page = await doc.getPage(n);
          const vue1 = page.getViewport({ scale: 1 });
          const vue = page.getViewport({ scale: Math.min(2, 1100 / vue1.width) });
          const c = document.createElement("canvas"); c.width = Math.round(vue.width); c.height = Math.round(vue.height);
          await page.render({ canvasContext: c.getContext("2d"), viewport: vue }).promise;
          liste.push({ largeur: vue1.width, hauteur: vue1.height, image: c.toDataURL("image/jpeg", 0.82) });
        }
        if (annule) return;
        setPages(liste);
        setPoses(liste.map((pg) => gabarit
          ? { actif: true, x: gabarit.tampon.x, y: gabarit.tampon.y }
          : { actif: true, x: pg.largeur - 190, y: pg.hauteur - 150 }));
        setEtat({ chargement: false, erreur: "" });
      } catch (e) {
        if (!annule) setEtat({ chargement: false, erreur: String(e?.message || e) });
      }
    })();
    return () => { annule = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Déplacement du tampon au doigt ou à la souris (coordonnées en points PDF).
  const debutGlisse = (e, n) => {
    e.preventDefault();
    const boite = e.currentTarget.parentElement.getBoundingClientRect();
    glisse.current = { n, boite, dx: e.clientX, dy: e.clientY, x0: poses[n].x, y0: poses[n].y };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const bouge = (e) => {
    const g = glisse.current; if (!g) return;
    const k = pages[g.n].largeur / g.boite.width;
    const x = g.x0 + (e.clientX - g.dx) * k, y = g.y0 + (e.clientY - g.dy) * k;
    setPoses((ps) => ps.map((p, i) => (i === g.n ? { ...p, x, y } : p)));
  };
  const finGlisse = () => { glisse.current = null; };

  const fabriquerPdf = async () => {
    const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");
    const pdf = await PDFDocument.load(octets.current, { ignoreEncryption: true });
    const png = await pdf.embedPng(base64VersOctets(tampon));
    const police = await pdf.embedFont(StandardFonts.Helvetica);
    pdf.getPages().forEach((page, n) => {
      const pose = poses[n]; if (!pose?.actif) return;
      const H = page.getHeight();
      const l = largeurTampon, h = l * png.height / png.width;
      page.drawImage(png, { x: pose.x, y: H - pose.y - h, width: l, height: h });
      if (gabarit?.nom && nom.trim()) page.drawText(nom.trim(), { x: gabarit.nom.x, y: H - gabarit.nom.y, size: gabarit.nom.taille, font: police, color: rgb(0.08, 0.1, 0.25) });
    });
    return pdf.save();
  };

  const apercuPdf = async () => {
    setErreurEnvoi("");
    try {
      const o = await fabriquerPdf();
      const url = URL.createObjectURL(new Blob([o], { type: "application/pdf" }));
      setPdfSigne(url);
      window.open(url, "_blank");
    } catch (e) { setErreurEnvoi(String(e?.message || e)); }
  };

  const signerEtEnvoyer = async () => {
    setErreurEnvoi("");
    try {
      setEnvoi("signature");
      const contenu = octetsVersBase64(await fabriquerPdf());
      setEnvoi("envoi");
      await appelerAssistantExecution({
        type: "email",
        item: { a: mail.a.trim(), objet: mail.objet, corps: mail.corps, repondre_a_id: item.repondre_a_id || item.email_id, pieces_jointes: [], pieces_jointes_contenu: [{ nom: item.nom_fichier || "Document signé.pdf", contenu }] },
      });
      let rangement = "";
      if (Array.isArray(item.client) && item.client.length) {
        setEnvoi("rangement");
        try {
          const res = await appelerOneDrive("ranger", { client: item.client, sous_dossier: item.modele === "cerfa_15498" ? "CERFA" : "DOCUMENTS", nom_fichier: item.nom_fichier || "Document signé.pdf", contenu });
          rangement = res?.chemin ? ` Copie rangée dans ${res.chemin}.` : " Copie rangée dans OneDrive.";
        } catch (e) { rangement = ` (La copie OneDrive n'a pas pu être rangée : ${String(e?.message || e)})`; }
      }
      setEnvoi("fini");
      onTermine(`Document signé (${pages.length} page${pages.length > 1 ? "s" : ""}) envoyé à ${mail.a.trim()}.${rangement}`);
    } catch (e) {
      setEnvoi(null);
      setErreurEnvoi(String(e?.message || e));
    }
  };

  const nbSignees = poses.filter((p) => p.actif).length;
  const occupe = !!envoi && envoi !== "fini";
  return (
    <Fenetre titre="Signer et renvoyer" sousTitre={item.nom_origine} icone="edit" onClose={occupe ? () => {} : onFermer}>
      {!tampon && (
        <div className="error">Ajoute d'abord la photo de ton tampon et de ta signature dans Paramètres → Entreprise.</div>
      )}
      {etat.chargement && <p className="hint">Chargement du document…</p>}
      {etat.erreur && <div className="error">Document illisible : {etat.erreur}</div>}
      {!etat.chargement && !etat.erreur && tampon && (
        <div className="signer-doc">
          <p className="hint">
            {pages.length} page{pages.length > 1 ? "s" : ""} : le document complet sera renvoyé.{" "}
            {gabarit ? "La signature est posée dans la case de l'installateur." : "Fais glisser la signature à sa place sur chaque page."}
          </p>
          <div className="signer-reglages">
            <label>Taille de la signature
              <input type="range" min="70" max="260" value={largeurTampon} onChange={(e) => setLargeurTampon(Number(e.target.value))} />
            </label>
            {gabarit?.nom && (
              <label>Nom du signataire<input value={nom} onChange={(e) => setNom(e.target.value)} /></label>
            )}
          </div>
          {pages.map((pg, n) => (
            <div key={n} className="signer-page-bloc">
              <label className="signer-page-tete">
                <input type="checkbox" checked={!!poses[n]?.actif} onChange={(e) => setPoses((ps) => ps.map((p, i) => (i === n ? { ...p, actif: e.target.checked } : p)))} />
                Signer la page {n + 1}
              </label>
              <div className="signer-page" onPointerMove={bouge} onPointerUp={finGlisse} onPointerCancel={finGlisse}>
                <img src={pg.image} alt={`Page ${n + 1}`} draggable={false} />
                {gabarit?.nom && poses[n]?.actif && nom.trim() && (
                  <span className="signer-nom" style={{ left: `${(gabarit.nom.x / pg.largeur) * 100}%`, top: `${((gabarit.nom.y - gabarit.nom.taille) / pg.hauteur) * 100}%`, fontSize: `${(gabarit.nom.taille / pg.largeur) * 100}cqw` }}>{nom.trim()}</span>
                )}
                {poses[n]?.actif && (
                  <img
                    src={tampon} alt="Signature" className="signer-tampon" draggable={false}
                    style={{ left: `${(poses[n].x / pg.largeur) * 100}%`, top: `${(poses[n].y / pg.hauteur) * 100}%`, width: `${(largeurTampon / pg.largeur) * 100}%` }}
                    onPointerDown={(e) => debutGlisse(e, n)}
                  />
                )}
              </div>
            </div>
          ))}
          <div className="signer-mail">
            <h4>Réponse</h4>
            <label>À<input type="email" value={mail.a} onChange={(e) => setMail({ ...mail, a: e.target.value })} /></label>
            <label>Objet<input value={mail.objet} onChange={(e) => setMail({ ...mail, objet: e.target.value })} /></label>
            <label>Message<textarea rows={6} value={mail.corps} onChange={(e) => setMail({ ...mail, corps: e.target.value })} /></label>
            <div className="assistant-action-pj"><span className="assistant-pj"><Icon name="report" size={12} /> {item.nom_fichier} — {pages.length} page{pages.length > 1 ? "s" : ""}, {nbSignees} signée{nbSignees > 1 ? "s" : ""}</span></div>
          </div>
          {erreurEnvoi && <div className="error">{erreurEnvoi}</div>}
          <div className="signer-boutons">
            <button type="button" className="btn-ghost" onClick={apercuPdf} disabled={occupe}>Voir le PDF signé</button>
            <button type="button" className="btn-primary" onClick={signerEtEnvoyer} disabled={occupe || !nbSignees || !ADRESSE_MAIL_VALIDE.test(mail.a.trim())}>
              <Icon name="send" size={15} /> {envoi === "signature" ? "Signature…" : envoi === "envoi" ? "Envoi…" : envoi === "rangement" ? "Rangement OneDrive…" : "Signer et envoyer"}
            </button>
          </div>
          {pdfSigne && <p className="hint">Si le PDF ne s'est pas ouvert : <a href={pdfSigne} target="_blank" rel="noreferrer" download={item.nom_fichier}>ouvrir le PDF signé</a>.</p>}
        </div>
      )}
    </Fenetre>
  );
}

function SinglePhotoField({ label, value, onChange }) {
  const fileRef = useRef();
  const handleFile = async (e) => {
    const fichier = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!fichier) return;
    try {
      onChange(await preparerImage(fichier));
    } catch (_err) {
      // Photo illisible : on laisse le champ en l'état plutôt que d'écraser.
    }
  };
  return (
    <div className="single-photo-field">
      <div className="signature-label">{label}</div>
      {value ? (
        <div className="single-photo-preview">
          <ImageStockee src={value} alt={label} />
          <button type="button" className="icon-btn" onClick={() => onChange("")}><Icon name="trash" size={14} /></button>
        </div>
      ) : (
        <button type="button" className="photo-upload" onClick={() => fileRef.current && fileRef.current.click()}>
          <Icon name="photo" size={16} /> Ajouter une photo
        </button>
      )}
      <input ref={fileRef} type="file" accept="image/*" hidden onChange={handleFile} />
    </div>
  );
}

/* ---------- Carte matériel dépliable (formulaire client) ---------- */
function CollapsibleMachineCard({ machine, index, defaultOpen, onChange, onRemove, removable }) {
  const [open, setOpen] = useState(!!defaultOpen);
  const extFirst = normalizeUnits(machine.exterieur)[0];
  const resume = [machine.type, extFirst?.marque].filter(Boolean).join(" — ") || `Matériel ${index + 1}`;

  return (
    <div className="card machine-editor-card">
      <button type="button" className="machine-section-toggle" onClick={() => setOpen(!open)}>
        <span>{resume}</span>
        <Icon name={open ? "chevronDown" : "chevronRight"} size={18} />
      </button>
      {open && <MachineEditor machine={machine} onChange={onChange} onRemove={onRemove} removable={removable} />}
    </div>
  );
}

function MachineEditor({ machine, onChange, onRemove, removable }) {
  const extList = normalizeUnits(machine.exterieur);
  const intList = normalizeUnits(machine.interieur);

  const updateExtAt = (idx, patch) => onChange({ ...machine, exterieur: extList.map((u, i) => (i === idx ? { ...u, ...patch } : u)) });
  const updateIntAt = (idx, patch) => onChange({ ...machine, interieur: intList.map((u, i) => (i === idx ? { ...u, ...patch } : u)) });
  const addExt = () => onChange({ ...machine, exterieur: [...extList, unitePropre()] });
  const addInt = () => onChange({ ...machine, interieur: [...intList, { marque: "", modele: "", serie: "", photo: "" }] });
  const removeExtAt = (idx) => onChange({ ...machine, exterieur: extList.filter((_, i) => i !== idx) });
  const removeIntAt = (idx) => onChange({ ...machine, interieur: intList.filter((_, i) => i !== idx) });

  return (
    <div className="machine-editor">
      <div className="row-between">
        <label style={{ flex: 1, marginRight: 12 }}>Type d'installation
          <select value={machine.type} onChange={(e) => onChange({ ...machine, type: e.target.value })}>
            {installTypes.map((t) => <option key={t}>{t}</option>)}
          </select>
        </label>
        {removable && (
          <button type="button" className="icon-btn" onClick={onRemove} title="Supprimer ce matériel">
            <Icon name="trash" size={16} />
          </button>
        )}
      </div>

      <h4 className="mt">Groupe extérieur</h4>
      {extList.map((u, idx) => (
        <div key={idx} className="unit-block">
          <div className="form-grid three">
            <label>Marque<input value={u.marque} onChange={(e) => updateExtAt(idx, { marque: e.target.value })} placeholder="Ex : Daikin" /></label>
            <label>Modèle<input value={u.modele} onChange={(e) => updateExtAt(idx, { modele: e.target.value })} placeholder="Ex : Altherma 3" /></label>
            <label>N° de série<input value={u.serie} onChange={(e) => updateExtAt(idx, { serie: e.target.value })} placeholder="N° de série" /></label>
          </div>
          <div className="form-grid">
            <label>Fluide frigorigène
              <select
                value={fluides.includes(u.fluide) || !u.fluide ? (u.fluide || "") : "__autre__"}
                onChange={(e) => updateExtAt(idx, { fluide: e.target.value === "__autre__" ? " " : e.target.value })}
              >
                <option value="">Non renseigné</option>
                {fluides.map((f) => <option key={f} value={f}>{f}</option>)}
                <option value="__autre__">Autre...</option>
              </select>
            </label>
            <label>Quantité (kg)
              <input
                type="number" step="0.01" min="0" inputMode="decimal"
                value={u.quantiteFluide || ""}
                onChange={(e) => updateExtAt(idx, { quantiteFluide: e.target.value })}
                placeholder="Ex : 2,45"
              />
            </label>
            <label>Puissance nominale
              <input
                value={u.puissance || ""}
                onChange={(e) => updateExtAt(idx, { puissance: e.target.value })}
                placeholder="Ex : 6,5 kW"
              />
            </label>
          </div>
          {u.fluide && !fluides.includes(u.fluide) && (
            <label className="block">Fluide (saisie libre)
              <input value={u.fluide.trim()} onChange={(e) => updateExtAt(idx, { fluide: e.target.value || " " })} placeholder="Ex : R422D" />
            </label>
          )}
          <div className="row-between">
            <SinglePhotoField label="Photo du groupe extérieur" value={u.photo} onChange={(photo) => updateExtAt(idx, { photo })} />
            {extList.length > 1 && (
              <button type="button" className="icon-btn" onClick={() => removeExtAt(idx)} title="Retirer ce groupe extérieur">
                <Icon name="trash" size={15} />
              </button>
            )}
          </div>
        </div>
      ))}
      <button type="button" className="btn-ghost small" onClick={addExt}>
        <Icon name="plus" size={14} /> Ajouter un groupe extérieur
      </button>

      <h4 className="mt">Unité intérieure</h4>
      {intList.map((u, idx) => (
        <div key={idx} className="unit-block">
          <div className="form-grid three">
            <label>Marque<input value={u.marque} onChange={(e) => updateIntAt(idx, { marque: e.target.value })} placeholder="Ex : Daikin" /></label>
            <label>Modèle<input value={u.modele} onChange={(e) => updateIntAt(idx, { modele: e.target.value })} placeholder="Ex : EHVX08S23D6V" /></label>
            <label>N° de série<input value={u.serie} onChange={(e) => updateIntAt(idx, { serie: e.target.value })} placeholder="N° de série" /></label>
          </div>
          <div className="row-between">
            <SinglePhotoField label="Photo de l'unité intérieure" value={u.photo} onChange={(photo) => updateIntAt(idx, { photo })} />
            {intList.length > 1 && (
              <button type="button" className="icon-btn" onClick={() => removeIntAt(idx)} title="Retirer cette unité intérieure">
                <Icon name="trash" size={15} />
              </button>
            )}
          </div>
        </div>
      ))}
      <button type="button" className="btn-ghost small" onClick={addInt}>
        <Icon name="plus" size={14} /> Ajouter une unité intérieure
      </button>
    </div>
  );
}

// Convertit exterieur/interieur en tableau d'unités, quel que soit le format
// stocké : ancien format (un seul objet) ou nouveau format (tableau) —
// garantit la compatibilité avec les clients déjà enregistrés.
// Fluides frigorigènes couramment rencontrés en climatisation et pompe à
// chaleur. La liste accélère la saisie sur le terrain ; « Autre » laisse la
// main libre pour un fluide absent de la liste.
const fluides = ["R32", "R410A", "R454B", "R290", "R134a", "R407C", "R1234ze", "R744 (CO2)", "R600a"];

function unitePropre(u) {
  return { marque: "", modele: "", serie: "", photo: "", fluide: "", quantiteFluide: "", puissance: "", ...(u || {}) };
}

function normalizeUnits(u) {
  if (Array.isArray(u)) return u.length > 0 ? u.map(unitePropre) : [unitePropre()];
  if (u && typeof u === "object") return [unitePropre(u)];
  return [unitePropre()];
}

// Convertit le matériel d'une fiche client au format utilisé dans les rapports
// (un identifiant propre à chaque carte, et des unités toujours complètes).
function machinesDepuisFiche(fiche) {
  return (fiche?.machines || []).map((m, i) => ({
    id: "mc" + i + "_" + Date.now(),
    type: m.type || installTypes[0],
    date: m.date || new Date().toLocaleDateString("fr-FR"),
    exterieur: normalizeUnits(m.exterieur).map(unitePropre),
    interieur: normalizeUnits(m.interieur).map(unitePropre),
  }));
}

function blankMachine() {
  return {
    id: "m" + Date.now() + Math.random().toString(16).slice(2),
    type: installTypes[0],
    date: new Date().toLocaleDateString("fr-FR"),
    exterieur: [unitePropre()],
    interieur: [unitePropre()],
  };
}

/* ---------- Création du contrat de maintenance depuis la fiche client ----------
   Reprend le matériel, l'adresse et les coordonnées déjà saisis, bascule
   automatiquement sur la version particulier ou B2B, laisse le montant libre,
   fait signer à l'écran et produit le PDF du contrat. */

function ContratForm({ client, settings, initial, onClose, onGenerated }) {
  const machinesDispo = client.machines || [];
  // `initial` : les paramètres d'un contrat déjà enregistré, pour le reprendre
  // et le refaire sans tout ressaisir.
  const d = initial || null;
  const serieDesUnites = (m) => [...normalizeUnits(m.exterieur), ...normalizeUnits(m.interieur)].map((u) => String(u.serie || "").trim()).filter(Boolean);
  const [typeContrat, setTypeContrat] = useState(() => d?.typeContrat || typeContratSuggere(machinesDispo));
  const [b2b, setB2b] = useState(d ? !!d.b2b : !!client.professionnel);
  const [selection, setSelection] = useState(() => {
    const series = new Set((d?.machines || []).flatMap(serieDesUnites));
    if (series.size === 0) return machinesDispo.map((m) => m.id);
    const gardees = machinesDispo.filter((m) => serieDesUnites(m).some((x) => series.has(x))).map((m) => m.id);
    return gardees.length > 0 ? gardees : machinesDispo.map((m) => m.id);
  });
  const [visites, setVisites] = useState(d?.visites || "1");
  const [mois, setMois] = useState(d?.mois || client.moisEcheance || "");
  const [periodicite, setPeriodicite] = useState(d?.periodicite || "");
  const [dateDebut, setDateDebut] = useState(d?.dateDebut || isoLocalAujourdhui());
  const [duree, setDuree] = useState(d?.duree || "1");
  const [montantHT, setMontantHT] = useState(d?.montantHT || "");
  const [tauxTva, setTauxTva] = useState(d?.tauxTva || "20");
  const [modalitesPaiement, setModalitesPaiement] = useState(d?.modalitesPaiement || "À réception de facture");
  const [adresseSite, setAdresseSite] = useState(d?.adresseSite || client.adresse || "");
  const [ballonEcs, setBallonEcs] = useState(d?.ballonEcs || "");
  const [emetteurs, setEmetteurs] = useState(d?.emetteurs || "");
  const [lieu, setLieu] = useState(d?.lieu || settings?.entreprise?.codePostalVille || "");
  const [conditionsParticulieres, setConditionsParticulieres] = useState(d?.conditionsParticulieres || "");
  const [showParticulieres, setShowParticulieres] = useState(!!d?.conditionsParticulieres);
  const [signatureTech, setSignatureTech] = useState(d?.signatureTech || "");
  const [signatureClient, setSignatureClient] = useState(d?.signatureClient || "");
  const [enCours, setEnCours] = useState(false);
  const [erreur, setErreur] = useState("");

  // Numéro figé pour un contrat repris, recalculé tant qu'il n'est pas enregistré.
  const reference = d?.reference || numeroContrat(dateDebut, client);

  const basculer = (id) => setSelection((l) => (l.includes(id) ? l.filter((x) => x !== id) : [...l, id]));
  const machinesRetenues = machinesDispo.filter((m) => selection.includes(m.id)).map(({ id, ...m }) => m);

  const ht = nombreDepuisSaisie(montantHT);
  const taux = nombreDepuisSaisie(tauxTva);
  const ttc = ht !== null && taux !== null ? ht * (1 + taux / 100) : null;

  const resumeMachine = (m) => {
    const ext = normalizeUnits(m.exterieur)[0];
    return [m.type, ext?.marque, ext?.modele].filter(Boolean).join(" — ") || "Matériel";
  };

  const generer = async () => {
    setErreur("");
    setEnCours(true);
    try {
      const donnees = {
        reference, typeContrat, b2b, machines: machinesRetenues, visites, mois, periodicite,
        dateDebut, duree, montantHT, tauxTva, modalitesPaiement, adresseSite, ballonEcs, emetteurs, lieu,
        conditionsParticulieres, signatureTech, signatureClient, dateSignature: isoLocalAujourdhui(),
      };
      const data = await genererContratPdfBase64(donnees, client, settings);
      // On garde les paramètres du contrat, signatures comprises, pour pouvoir
      // le reprendre et le refaire plus tard sans tout ressaisir.
      const details = {
        reference, typeContrat, b2b, machines: machinesRetenues, visites, mois, periodicite,
        dateDebut, duree, montantHT, tauxTva, modalitesPaiement, adresseSite, ballonEcs, emetteurs, lieu,
        conditionsParticulieres, signatureTech, signatureClient, dateSignature: donnees.dateSignature,
      };
      onGenerated(
        {
          nom: "Contrat maintenance - " + (client.raisonSociale || client.nom || "client") + ".pdf",
          data,
          dateAjout: new Date().toLocaleDateString("fr-FR"),
          ajouteLe: Date.now(),
          signe: !!signatureClient,
          details,
        },
        mois
      );
    } catch (e) {
      noterIncident("contrat", "Génération du contrat impossible", String(e?.message || e));
      setErreur("La génération du PDF a échoué. Réessaie, ou allège le contrat (moins de matériel) si l'appareil manque de mémoire.");
    } finally {
      setEnCours(false);
    }
  };

  // La fenêtre est sortie du formulaire client : une carte en verre dépoli
  // (backdrop-filter) devient le repère des éléments en position fixe, ce qui
  // collait la fenêtre dans le formulaire au lieu de la centrer sur l'écran.
  return createPortal(
    <div className="pdf-modal-overlay" onClick={onClose}>
      <div className="pdf-modal-box contrat-modal-box" onClick={(e) => e.stopPropagation()}>
        <div className="pdf-modal-toolbar">
          <span className="pdf-modal-title"><Icon name="report" size={16} /> {d ? "Modifier le contrat" : "Contrat de maintenance"} — {client.raisonSociale || client.nom}</span>
          <button className="btn-ghost small" onClick={onClose}>Fermer</button>
        </div>

        <div className="contrat-form-corps">
          <div className="form-grid">
            <label>Type d'installation
              <select value={typeContrat} onChange={(e) => setTypeContrat(e.target.value)}>
                {TYPES_CONTRAT.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
              </select>
            </label>
            <label>Version du contrat
              <select value={b2b ? "b2b" : "b2c"} onChange={(e) => setB2b(e.target.value === "b2b")}>
                <option value="b2c">Particulier (Code de la consommation)</option>
                <option value="b2b">Professionnel — B2B</option>
              </select>
            </label>
          </div>
          <span className="hint">
            {b2b
              ? "Version B2B : reconduction tacite avec préavis de 3 mois par LRAR, sans droit de rétractation ni clause de médiation de la consommation."
              : "Version particulier : reproduction des articles L. 215-1 et suivants, droit de rétractation de 14 jours et médiateur de la consommation."}
          </span>

          <div className="form-grid mt">
            <label>Date de début du contrat
              <input type="date" value={dateDebut} onChange={(e) => setDateDebut(e.target.value)} />
            </label>
            <label>Durée initiale
              <select value={duree} onChange={(e) => setDuree(e.target.value)}>
                <option value="1">1 an</option>
                <option value="2">2 ans</option>
                <option value="3">3 ans</option>
              </select>
            </label>
            <label>Visites d'entretien par an
              <select value={visites} onChange={(e) => setVisites(e.target.value)}>
                <option value="1">1 visite</option>
                <option value="2">2 visites</option>
                <option value="3">3 visites</option>
                <option value="4">4 visites</option>
              </select>
            </label>
            <label>Mois d'intervention
              <select value={mois} onChange={(e) => setMois(e.target.value)}>
                <option value="">Non précisé</option>
                {MOIS_LISIBLES.map((m, i) => (i === 0 ? null : <option key={i} value={String(i)}>{m.charAt(0).toUpperCase() + m.slice(1)}</option>))}
              </select>
            </label>
          </div>
          <p className="hint contrat-reference">N° de contrat : <strong>{reference}</strong></p>

          <label className="block">Périodicité (texte du contrat)
            <input value={periodicite} onChange={(e) => setPeriodicite(e.target.value)} placeholder="Ex : Annuelle" />
          </label>
          <span className="hint">Sur le contrat : « {textePeriodicite(periodicite, mois)} » — le mois d'intervention est ajouté automatiquement.</span>

          <div className="form-grid mt">
            <label>Prix annuel HT (€)
              <input inputMode="decimal" value={montantHT} onChange={(e) => setMontantHT(e.target.value)} placeholder="Ex : 150" />
            </label>
            <label>TVA
              <select value={tauxTva} onChange={(e) => setTauxTva(e.target.value)}>
                {TAUX_TVA.map((t) => <option key={t.valeur} value={t.valeur}>{t.libelle}</option>)}
              </select>
            </label>
          </div>
          <p className="hint contrat-ttc">{ttc !== null ? "Prix annuel TTC : " + montantLisible(ttc) + " €" : "Prix annuel TTC : —"}</p>
          <label className="block">Modalités et échéance de paiement
            <input value={modalitesPaiement} onChange={(e) => setModalitesPaiement(e.target.value)} placeholder="Ex : à réception de facture" />
          </label>

          <label className="block mt">Adresse d'installation
            <input value={adresseSite} onChange={(e) => setAdresseSite(e.target.value)} placeholder="Reprise de la fiche client" />
          </label>

          {typeContrat === "air_eau" && (
            <div className="form-grid">
              <label>Ballon ECS associé
                <input value={ballonEcs} onChange={(e) => setBallonEcs(e.target.value)} placeholder="Marque / volume" />
              </label>
              <label>Type d'émetteurs de chauffage
                <input value={emetteurs} onChange={(e) => setEmetteurs(e.target.value)} placeholder="Ex : plancher chauffant" />
              </label>
            </div>
          )}

          <label className="block mt">Matériel couvert ({selection.length}/{machinesDispo.length})</label>
          {machinesDispo.length === 0 && (
            <p className="empty">Aucun matériel sur la fiche client. Ajoute-le d'abord : marque, modèle, n° de série, puissance et charge de fluide sont repris automatiquement dans le contrat.</p>
          )}
          <div className="contrat-machines">
            {machinesDispo.map((m) => (
              <label key={m.id} className="check-inline contrat-machine-ligne">
                <input type="checkbox" checked={selection.includes(m.id)} onChange={() => basculer(m.id)} />
                <span>{resumeMachine(m)}</span>
              </label>
            ))}
          </div>

          <button type="button" className="machine-section-toggle section-toggle-bar mt" onClick={() => setShowParticulieres(!showParticulieres)}>
            <span>Conditions particulières (facultatif)</span>
            <Icon name={showParticulieres ? "chevronDown" : "chevronRight"} size={18} />
          </button>
          {showParticulieres && (
            <>
              <textarea className="contrat-clauses" value={conditionsParticulieres} onChange={(e) => setConditionsParticulieres(e.target.value)} rows={5} placeholder="Ex : première visite offerte, remise fidélité, accès par le portail arrière…" />
              <span className="hint">Ajouté en dernier article du contrat. Les articles standards ne bougent pas.</span>
            </>
          )}

          <label className="block mt">Fait à
            <input value={lieu} onChange={(e) => setLieu(e.target.value)} placeholder="Ville" />
          </label>

          <label className="block mt">Signatures — précédées de la mention « Lu et approuvé »</label>
          <div className="signatures-edit">
            <SignaturePad label="Pour le Prestataire" value={signatureTech} onChange={setSignatureTech} />
            <SignaturePad label="Pour le Client" value={signatureClient} onChange={setSignatureClient} />
          </div>
          <span className="hint">
            {d
              ? "Les signatures du contrat précédent sont reprises. Si tu modifies les conditions (prix, durée, matériel), efface-les et fais signer à nouveau."
              : "Le client signe directement à l'écran, au doigt ou au stylet. La signature est intégrée au PDF."}
          </span>

          {erreur && <p className="hint alerte"><Icon name="alert" size={13} /> {erreur}</p>}
        </div>

        <div className="form-actions contrat-form-actions">
          <button className="btn-ghost" onClick={onClose} disabled={enCours}>Annuler</button>
          <button className="btn-primary" onClick={generer} disabled={enCours}>
            {enCours ? "Génération du PDF…" : d ? "Enregistrer le contrat modifié" : "Générer le contrat"}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

function ClientForm({ editingClient, settings, onCancel, onSubmit }) {
  const isEditing = !!editingClient;
  const [nom, setNom] = useState(editingClient?.nom || "");
  const [raisonSociale, setRaisonSociale] = useState(editingClient?.raisonSociale || "");
  const [estProfessionnel, setEstProfessionnel] = useState(
    typeof editingClient?.professionnel === "boolean"
      ? editingClient.professionnel
      : !!(editingClient?.raisonSociale || editingClient?.siren || editingClient?.tva)
  );
  const [siren, setSiren] = useState(editingClient?.siren || "");
  const [tva, setTva] = useState(editingClient?.tva || "");
  const [moisEcheance, setMoisEcheance] = useState(editingClient?.moisEcheance || "");
  const [adresse, setAdresse] = useState(editingClient?.adresse || "");
  const [email, setEmail] = useState(editingClient?.email || "");
  const [tel, setTel] = useState(editingClient?.tel || "");
  const [machines, setMachines] = useState(() => {
    const existing = (editingClient?.machines || []).map((m, i) => ({
      id: "m" + i + "_" + Date.now(),
      type: m.type || installTypes[0],
      date: m.date || new Date().toLocaleDateString("fr-FR"),
      exterieur: normalizeUnits(m.exterieur).map(unitePropre),
      interieur: normalizeUnits(m.interieur).map(unitePropre),
    }));
    return existing;
  });
  // Contrats du client (plusieurs possibles).
  const [contrats, setContrats] = useState(() => contratsDe(editingClient));
  const [contratVu, setContratVu] = useState(null);
  const [contratEdite, setContratEdite] = useState(null); // id du contrat refait, null = nouveau
  const nouveauContrat = (doc, liste) => {
    const rang = Math.max(0, ...liste.map((k) => Number(k.rang) || 1)) + 1;
    return { ...doc, id: "k" + Date.now().toString(36), rang };
  };
  const [blankContractType, setBlankContractType] = useState(null); // "air_air" | "air_eau" | "air_air_b2b" | "air_eau_b2b" | null
  const [showContratForm, setShowContratForm] = useState(false);
  const [contratAModifier, setContratAModifier] = useState(null);
  const contractFileRef = useRef();

  const addMachine = () => setMachines((list) => [...list, blankMachine()]);
  const updateMachine = (id, next) => setMachines((list) => list.map((m) => (m.id === id ? next : m)));
  const removeMachine = (id) => setMachines((list) => list.filter((m) => m.id !== id));

  const handleContractUpload = (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const base64 = String(ev.target.result).split(",")[1];
      const doc = { nom: file.name, data: base64, dateAjout: new Date().toLocaleDateString("fr-FR"), ajouteLe: Date.now() };
      setContrats((liste) => [...liste, nouveauContrat(doc, liste)]);
    };
    reader.readAsDataURL(file);
    e.target.value = "";
  };

  const submit = () => {
    if (!nom) return;
    const cleanedMachines = machines
      .filter((m) =>
        m.exterieur.some((u) => u.marque.trim() || u.serie.trim()) ||
        m.interieur.some((u) => u.marque.trim() || u.serie.trim())
      )
      .map(({ id, ...m }) => m);
    onSubmit(ficheAvecContrats({
      ...(isEditing ? editingClient : {}),
      id: isEditing ? editingClient.id : "c" + Date.now(),
      nom, raisonSociale, siren, tva, adresse, email, tel, moisEcheance,
      // La case « Professionnel » est enregistrée telle quelle : c'est elle qui
      // décide de la nature de la fiche créée dans Pennylane (société ou
      // particulier), et non la présence d'une raison sociale.
      professionnel: estProfessionnel,
      machines: cleanedMachines,
    }, contrats));
  };

  return (
    <div className="card form-card">
      <div className="form-grid">
        <label>Nom et prénom<input value={nom} onChange={(e) => setNom(e.target.value)} placeholder="Ex : Martin Jean" /></label>
        <label className="check-inline">
          <input type="checkbox" checked={estProfessionnel} onChange={(e) => { setEstProfessionnel(e.target.checked); if (!e.target.checked) { setRaisonSociale(""); setSiren(""); setTva(""); } }} /> Professionnel
        </label>
        {estProfessionnel && (
          <>
            <div className="field-col">
              Raison sociale
              <EntrepriseInput
                value={raisonSociale}
                onChange={setRaisonSociale}
                onSelectEntreprise={(e) => {
                  // Un seul geste renseigne les trois informations légales, et
                  // l'adresse du siège si le champ est encore vide.
                  setRaisonSociale(e.nom);
                  setSiren(formaterSiren(e.siren));
                  setTva(tvaDepuisSiren(e.siren));
                  if (!adresse.trim() && e.adresse) setAdresse(e.adresse);
                }}
                placeholder="Tapez le nom de l'entreprise, la liste se complète..."
              />
              <span className="hint">Choisissez l'entreprise dans la liste : SIREN et TVA seront remplis automatiquement.</span>
            </div>

            <label>SIREN
              <input value={siren} onChange={(e) => setSiren(formaterSiren(e.target.value))} inputMode="numeric" placeholder="Ex : 123 456 789" />
              {/* On n'alerte qu'une fois les neuf chiffres saisis : sinon le
                  message clignoterait pendant toute la frappe. */}
              {siren.replace(/\D/g, "").length === 9 && !sirenCleValide(siren) && (
                <span className="hint alerte">
                  <Icon name="alert" size={12} /> Ce SIREN comporte une erreur : vérifiez les chiffres.
                </span>
              )}
              {siren.trim() && sirenCleValide(siren) && !tva.trim() && (
                <button type="button" className="btn-ghost small mt-xs" onClick={() => setTva(tvaDepuisSiren(siren))}>
                  Calculer le n° de TVA
                </button>
              )}
            </label>

            <label>N° de TVA intracommunautaire
              <input value={tva} onChange={(e) => setTva(e.target.value.toUpperCase())} placeholder="Ex : FR12345678900" />
              {tva.trim() && sirenCleValide(siren) && tva.replace(/\s/g, "").toUpperCase() !== tvaDepuisSiren(siren) && (
                <span className="hint alerte">
                  <Icon name="alert" size={12} /> Ce numéro ne correspond pas au SIREN saisi (attendu : {tvaDepuisSiren(siren)}).
                </span>
              )}
            </label>
          </>
        )}
        <label>Téléphone<input value={tel} onChange={(e) => setTel(formaterTelephone(e.target.value))} inputMode="tel" placeholder="06 00 00 00 00" /></label>
        <div className="field-col">
          Adresse
          <AdresseInput value={adresse} onChange={setAdresse} placeholder="Commencez à taper l'adresse..." />
        </div>
        <label>Email<input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="nom@email.fr" /></label>
        <label>Mois de l'entretien contractuel (facultatif)
          <select value={moisEcheance} onChange={(e) => setMoisEcheance(e.target.value)}>
            <option value="">Non défini</option>
            <option value="1">Janvier</option>
            <option value="2">Février</option>
            <option value="3">Mars</option>
            <option value="4">Avril</option>
            <option value="5">Mai</option>
            <option value="6">Juin</option>
            <option value="7">Juillet</option>
            <option value="8">Août</option>
            <option value="9">Septembre</option>
            <option value="10">Octobre</option>
            <option value="11">Novembre</option>
            <option value="12">Décembre</option>
          </select>
          <span className="hint">Un rappel est créé automatiquement 1 mois avant, si un contrat est rattaché à ce client.</span>
        </label>
      </div>

      <label className="block">Matériel installé</label>
      {machines.map((m, i) => (
        <CollapsibleMachineCard
          key={m.id}
          machine={m}
          index={i}
          defaultOpen
          onChange={(next) => updateMachine(m.id, next)}
          onRemove={() => removeMachine(m.id)}
          removable
        />
      ))}
      {machines.length === 0 && <p className="empty">Aucun matériel renseigné.</p>}
      <button type="button" className="btn-ghost small" onClick={addMachine}><Icon name="plus" size={14} /> Ajouter un matériel</button>

      <label className="block mt">Contrat de maintenance</label>
      <div className="contract-box">
        {contrats.length > 0 && (
          <div className="contrats-liste">
            {contrats.map((k) => (
              <div key={k.id} className="contrat-ligne">
                <Icon name="check" size={14} />
                <span className="contrat-ligne-nom">{libelleContrat(k)}</span>
                <button type="button" className="contract-view-link" onClick={() => setContratVu(k)}>Voir</button>
                {k.details && (
                  <button type="button" className="contract-view-link" onClick={() => { setContratEdite(k.id); setContratAModifier(k.details); setShowContratForm(true); }}>Modifier</button>
                )}
                <button type="button" className="icon-btn" onClick={() => { if (window.confirm(`Retirer ce contrat de la fiche ?\n${libelleContrat(k)}`)) setContrats((l) => l.filter((x) => x.id !== k.id)); }} title="Retirer ce contrat">
                  <Icon name="trash" size={13} />
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="contrat-creer">
          <button type="button" className="btn-primary small" onClick={() => { setContratEdite(null); setContratAModifier(null); setShowContratForm(true); }}>
            <Icon name="plus" size={14} /> {contrats.length ? "Créer un autre contrat depuis cette fiche" : "Créer le contrat depuis cette fiche"}
          </button>
          <span className="hint">
            Le matériel, l'adresse et les coordonnées de la fiche sont repris automatiquement. Montant libre,
            signature à l'écran, PDF enregistré sur la fiche et rangé dans le dossier du client.
            {contrats.length ? " Un client peut avoir plusieurs contrats (par exemple un pour la clim, un pour la PAC air/eau) : « Modifier » rouvre un contrat tel quel et refait son PDF." : ""}
          </span>
        </div>

        <div className="contract-templates-group contrat-modeles-vierges">
          <span className="contract-templates-label">Modèles vierges — Standard</span>
          <div className="contract-templates">
            <button type="button" className="btn-ghost small btn-b2b" onClick={() => setBlankContractType("air_air")}>
              <Icon name="report" size={14} /> PAC air/air
            </button>
            <button type="button" className="btn-ghost small btn-b2b" onClick={() => setBlankContractType("air_eau")}>
              <Icon name="report" size={14} /> PAC air/eau
            </button>
          </div>
        </div>
        <div className="contract-templates-group mt">
          <span className="contract-templates-label">B2B (clients professionnels)</span>
          <div className="contract-templates">
            <button type="button" className="btn-ghost small btn-b2b" onClick={() => setBlankContractType("air_air_b2b")}>
              <Icon name="report" size={14} /> PAC air/air B2B
            </button>
            <button type="button" className="btn-ghost small btn-b2b" onClick={() => setBlankContractType("air_eau_b2b")}>
              <Icon name="report" size={14} /> PAC air/eau B2B
            </button>
          </div>
        </div>
        <span className="hint">Ouvre le modèle de contrat vierge correspondant, à remplir et faire signer.</span>

        <div className="contract-import mt">
          <button type="button" className="btn-ghost small" onClick={() => contractFileRef.current.click()}>
            <Icon name="photo" size={14} /> {contrats.length ? "Importer un autre contrat signé (PDF)" : "Importer le contrat signé (PDF)"}
          </button>
          <input ref={contractFileRef} type="file" accept="application/pdf" hidden onChange={handleContractUpload} />
        </div>
      </div>

      {blankContractType === "air_air" && (
        <PdfFileModal
          base64={BLANK_CONTRACT_PDF_BASE64}
          filename="Contrat-entretien-PAC-air-air.pdf"
          title="Modèle de contrat — Pompe à chaleur air/air"
          onClose={() => setBlankContractType(null)}
        />
      )}
      {blankContractType === "air_eau" && (
        <PdfFileModal
          base64={BLANK_CONTRACT_AIR_EAU_PDF_BASE64}
          filename="Contrat-entretien-PAC-air-eau.pdf"
          title="Modèle de contrat — Pompe à chaleur air/eau"
          onClose={() => setBlankContractType(null)}
        />
      )}
      {blankContractType === "air_air_b2b" && (
        <PdfFileModal
          base64={BLANK_CONTRACT_B2B_PDF_BASE64}
          filename="Contrat-entretien-PAC-air-air-B2B.pdf"
          title="Modèle de contrat B2B — Pompe à chaleur air/air"
          onClose={() => setBlankContractType(null)}
        />
      )}
      {blankContractType === "air_eau_b2b" && (
        <PdfFileModal
          base64={BLANK_CONTRACT_AIR_EAU_B2B_PDF_BASE64}
          filename="Contrat-entretien-PAC-air-eau-B2B.pdf"
          title="Modèle de contrat B2B — Pompe à chaleur air/eau"
          onClose={() => setBlankContractType(null)}
        />
      )}
      {contratVu?.data && (
        <PdfFileModal
          base64={contratVu.data}
          filename={contratVu.nom || "contrat.pdf"}
          title={"Contrat — " + nom}
          onClose={() => setContratVu(null)}
        />
      )}

      {showContratForm && (
        <ContratForm
          key={contratAModifier ? "contrat-edition" : "contrat-nouveau"}
          client={{ nom, raisonSociale, adresse, email, tel, siren, tva, professionnel: estProfessionnel, moisEcheance, machines }}
          settings={settings}
          initial={contratAModifier}
          onClose={() => setShowContratForm(false)}
          onGenerated={(doc, moisChoisi) => {
            // Contrat refait : il garde sa place (et son fichier OneDrive) ;
            // sinon il s'ajoute aux contrats du client.
            const liste = contratEdite && contrats.some((k) => k.id === contratEdite)
              ? contrats.map((k) => (k.id === contratEdite ? { ...k, ...doc, id: k.id, rang: k.rang, onedrive: k.onedrive } : k))
              : [...contrats, nouveauContrat(doc, contrats)];
            setContrats(liste);
            if (moisChoisi && !moisEcheance) setMoisEcheance(moisChoisi);
            setShowContratForm(false);
            setContratVu(liste.find((k) => k.id === contratEdite) || liste[liste.length - 1]);
          }}
        />
      )}

      <div className="form-actions">
        <button className="btn-ghost" onClick={onCancel}>Annuler</button>
        <button className="btn-primary" onClick={submit}>{isEditing ? "Enregistrer les modifications" : "Ajouter le client"}</button>
      </div>
    </div>
  );
}

/* ---------- Planning ---------- */
/* ---------- Tâches sur plusieurs jours et vacances ----------
   Une tâche peut avoir une date de fin (dateFin) : elle apparaît alors sur
   chaque jour, de la date de début à la date de fin. Les vacances sont des
   tâches de catégorie « vacances » : jours bloqués, en rose sur le calendrier. */
const MAX_JOURS_TACHE = 62;
const estVacances = (p) => p?.categorie === "vacances";
const finDeTache = (p) => (p?.dateFin && p.dateFin > p.date ? p.dateFin : p?.date);

function joursDeTache(p) {
  if (!p?.date) return [];
  const fin = finDeTache(p);
  const jours = [];
  const d = new Date(p.date + "T12:00:00");
  for (let i = 0; i < MAX_JOURS_TACHE; i++) {
    const iso = toLocalISODate(d);
    if (iso > fin) break;
    jours.push(iso);
    d.setDate(d.getDate() + 1);
  }
  return jours;
}

function couvreJour(p, iso) {
  return !!p?.date && p.date <= iso && iso <= finDeTache(p);
}

function dateCourte(iso) {
  if (!iso) return "";
  return new Date(iso + "T12:00:00").toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" });
}

function Planning({ planning, clients, showForm, setShowForm, onAdd, onToggle, onToggleRappel, onCreateReport, onDelete, dateDemandee }) {
  const interventions = planning.filter((p) => p.categorie !== "relance" && !estVacances(p));
  const grouped = {};
  interventions.forEach((p) => joursDeTache(p).forEach((jour) => (grouped[jour] = grouped[jour] || []).push(p)));
  Object.values(grouped).forEach((liste) => liste.sort((a, b) => String(a.heure || "99").localeCompare(String(b.heure || "99"))));
  const vacances = planning.filter(estVacances);
  const joursVacances = new Set(vacances.flatMap(joursDeTache));
  const vacancesDuJour = (iso) => vacances.filter((v) => couvreJour(v, iso));
  const dates = Object.keys(grouped).sort();
  const dateCounts = {};
  const dateHeures = {};
  dates.forEach((d) => {
    dateCounts[d] = grouped[d].length;
    dateHeures[d] = grouped[d].reduce((total, t) => total + dureeEnHeures(t.duree), 0);
  });
  // On ouvre toujours le planning sur la journée en cours (et non sur la plus
  // ancienne date programmée). Si l'application reste ouverte au passage de
  // minuit, ou revient au premier plan un autre jour, la sélection bascule
  // automatiquement sur le nouveau jour.
  const [selectedDate, setSelectedDate] = useState(() => dateDemandee?.date || toLocalISODate(new Date()));
  const jourAffiche = useRef(toLocalISODate(new Date()));
  // Ouvert depuis un jour précis (tableau de bord) : ce jour est affiché, et
  // on descend jusqu'à son détail.
  const detailJourRef = useRef(null);
  useEffect(() => {
    if (!dateDemandee?.date) return undefined;
    setSelectedDate(dateDemandee.date);
    const t = setTimeout(() => detailJourRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 120);
    return () => clearTimeout(t);
  }, [dateDemandee?.token]);

  useEffect(() => {
    const verifierJour = () => {
      const aujourdhui = toLocalISODate(new Date());
      if (aujourdhui !== jourAffiche.current) {
        jourAffiche.current = aujourdhui;
        setSelectedDate(aujourdhui);
      }
    };
    const timer = setInterval(verifierJour, 60000);
    document.addEventListener("visibilitychange", verifierJour);
    window.addEventListener("focus", verifierJour);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", verifierJour);
      window.removeEventListener("focus", verifierJour);
    };
  }, []);
  // Recherche : un client, un titre, une ville… Les rendez-vous à venir
  // d'abord (du plus proche au plus lointain), puis les passés (du plus récent).
  const [recherche, setRecherche] = useState("");
  const motsRecherche = normaliserRecherche(recherche).trim().split(/\s+/).filter(Boolean);
  const aujourdhuiIso = toLocalISODate(new Date());
  const resultatsRecherche = motsRecherche.length ? planning
    .filter((p) => p.categorie !== "relance")
    .filter((p) => {
      const fiche = clients.find((c) => c.nom === p.client);
      const texte = normaliserRecherche([p.titre, p.client, nomAffiche(p.client, clients), p.notes, p.adresse, fiche?.adresse, fiche?.ville, fiche?.telephone, estVacances(p) ? "vacances" : ""].filter(Boolean).join(" "));
      return motsRecherche.every((m) => texte.includes(m));
    })
    .sort((a, b) => {
      const aVenir = (p) => finDeTache(p) >= aujourdhuiIso;
      if (aVenir(a) !== aVenir(b)) return aVenir(a) ? -1 : 1;
      const cle = (p) => `${p.date} ${p.heure && p.heure !== "—" ? p.heure : "99"}`;
      return aVenir(a) ? cle(a).localeCompare(cle(b)) : cle(b).localeCompare(cle(a));
    }) : [];
  const ouvrirResultat = (p) => {
    // Rendez-vous sur plusieurs jours déjà commencé : on montre aujourd'hui.
    const jour = p.date < aujourdhuiIso && finDeTache(p) >= aujourdhuiIso ? aujourdhuiIso : p.date;
    setSelectedDate(jour);
    setRecherche("");
    setTimeout(() => detailJourRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 120);
  };

  const [editingTask, setEditingTask] = useState(null);
  // Duplication : le formulaire s'ouvre rempli avec la tâche d'origine, mais
  // enregistre une nouvelle tâche (l'originale ne bouge pas).
  const [copieTache, setCopieTache] = useState(null);

  const openNewTaskForm = () => { setEditingTask(null); setCopieTache(null); setShowForm(!showForm || !!editingTask || !!copieTache); };
  const openEditTaskForm = (task) => { setCopieTache(null); setEditingTask(task); setShowForm(true); };
  const openDuplicateTaskForm = (task) => { setEditingTask(null); setCopieTache(task); setShowForm(true); };
  const closeTaskForm = () => { setShowForm(false); setEditingTask(null); setCopieTache(null); };
  const formulaireRef = useRef(null);
  // Le formulaire s'ouvre en haut de la page : sur téléphone, on y descend
  // pour qu'il ne reste pas hors de vue.
  useEffect(() => {
    if (showForm && (editingTask || copieTache)) formulaireRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [showForm, editingTask, copieTache]);

  return (
    <div>
      <header className="page-head row-between">
        <div>
          <h1>Planning</h1>
          <p>Interventions programmées et rappels — cliquez un jour du calendrier pour voir son détail</p>
        </div>
        <button className="btn-primary" onClick={openNewTaskForm}>
          <Icon name="plus" size={16} /> Nouvelle tâche
        </button>
      </header>

      {showForm && (
        <div ref={formulaireRef} className="ancre-formulaire">
        <TaskForm
          key={editingTask?.id || (copieTache ? "copie-" + copieTache.id : "nouvelle")}
          clients={clients}
          initialDate={selectedDate}
          editingTask={editingTask}
          copieDe={copieTache}
          joursVacances={joursVacances}
          autoriserVacances
          onCancel={closeTaskForm}
          onSubmit={(t) => { onAdd(t); closeTaskForm(); }}
        />
        </div>
      )}

      <div className="recherche-client recherche-planning">
        <input
          type="search"
          value={recherche}
          onChange={(e) => setRecherche(e.target.value)}
          placeholder="Rechercher un rendez-vous : client, intervention, ville…"
        />
        {recherche && (
          <button type="button" className="icon-btn" onClick={() => setRecherche("")} title="Effacer la recherche">
            <Icon name="close" size={15} />
          </button>
        )}
      </div>
      {motsRecherche.length > 0 && (
        <section className="card resultats-planning">
          <h3>{resultatsRecherche.length === 0 ? "Aucun rendez-vous trouvé" : `${resultatsRecherche.length} rendez-vous trouvé${resultatsRecherche.length > 1 ? "s" : ""}`}</h3>
          {resultatsRecherche.length > 0 && (
            <ul className="list">
              {resultatsRecherche.slice(0, 40).map((p) => {
                const passe = finDeTache(p) < aujourdhuiIso;
                return (
                  <li key={p.id} className={"row clickable" + (p.fait ? " done" : "") + (passe ? " passe" : "")} onClick={() => ouvrirResultat(p)}>
                    <div className="resultat-date">
                      <span className="resultat-jour">{new Date(p.date + "T12:00:00").toLocaleDateString("fr-FR", { weekday: "short" }).replace(".", "")}</span>
                      <span className="resultat-num">{new Date(p.date + "T12:00:00").getDate()}</span>
                      <span className="resultat-mois">{new Date(p.date + "T12:00:00").toLocaleDateString("fr-FR", { month: "short", ...(p.date.slice(0, 4) !== aujourdhuiIso.slice(0, 4) ? { year: "2-digit" } : {}) }).replace(".", "")}</span>
                    </div>
                    <div className="grow">
                      <div className="row-title">{estVacances(p) ? `🌴 ${p.titre || "Vacances"}` : p.titre}</div>
                      <div className="row-sub">
                        {!estVacances(p) && nomAffiche(p.client, clients)}{p.heure && p.heure !== "—" ? ` · ${p.heure.replace(":", "h")}` : ""}{p.duree ? ` · ${p.duree}` : ""}
                        {finDeTache(p) !== p.date ? ` · jusqu'au ${dateCourte(finDeTache(p))}` : ""}
                      </div>
                    </div>
                    {p.fait ? <span className="pill pill-ok">Fait</span> : passe ? <span className="pill pill-muted">Passé</span> : null}
                  </li>
                );
              })}
            </ul>
          )}
          {resultatsRecherche.length > 40 && <p className="hint">Les 40 premiers sont affichés : précise ta recherche.</p>}
        </section>
      )}

      <MiniCalendar dateCounts={dateCounts} dateHeures={dateHeures} joursVacances={joursVacances} selectedDate={selectedDate} onSelectDate={setSelectedDate} />

      {selectedDate && (
        <section className="card planning-day" ref={detailJourRef} style={{ scrollMarginTop: 70 }}>
          <h3>{new Date(selectedDate).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" })}</h3>
          {vacancesDuJour(selectedDate).map((v) => (
            <div key={v.id} className="bandeau-vacances">
              <span className="bandeau-vacances-texte">
                <strong>🌴 {v.titre || "Vacances"}</strong>
                <span>{finDeTache(v) !== v.date ? `du ${dateCourte(v.date)} au ${dateCourte(finDeTache(v))}` : dateCourte(v.date)}</span>
                {v.notes && v.notes.trim() ? <span className="tache-notes">{v.notes}</span> : null}
              </span>
              <span className="groupe-modifier">
                <button type="button" className="btn-action modifier" onClick={() => openEditTaskForm(v)}>
                  <Icon name="edit" size={15} /> Modifier
                </button>
                <DeleteButton onConfirm={() => onDelete(v.id)} label="" />
              </span>
            </div>
          ))}
          {grouped[selectedDate] ? (
            <ul className="list">
              {grouped[selectedDate].map((p) => (
                <li
                  key={p.id}
                  className={"row clickable" + (p.fait ? " done" : "")}
                  onClick={() => onCreateReport(p)}
                  title="Créer le rapport pour cette tâche"
                >
                  <button className={"check-circle" + (p.fait ? " checked" : "")} onClick={(e) => { e.stopPropagation(); onToggle(p.id); }}>
                    {p.fait && <Icon name="check" size={13} />}
                  </button>
                  <div className="grow">
                    <div className="row-title">{p.titre}</div>
                    <div className="row-sub">
                      {nomAffiche(p.client, clients)} {p.heure !== "—" && `· ${p.heure}`}{p.duree && ` · ${p.duree}`}
                      {finDeTache(p) !== p.date && (
                        <span className="pill pill-plusieurs-jours">
                          Jour {joursDeTache(p).indexOf(selectedDate) + 1}/{joursDeTache(p).length} · jusqu'au {dateCourte(finDeTache(p))}
                        </span>
                      )}
                    </div>
                    {(() => {
                      const fiche = clients.find((c) => c.nom === p.client);
                      const adresseTache = (p.adresse && p.adresse.trim()) || (fiche && fiche.adresse);
                      const telTache = (p.tel && p.tel.trim()) || (fiche && fiche.tel);
                      return (
                        <>
                          {adresseTache ? <AdresseLien adresse={adresseTache} /> : null}
                          {telTache ? <TelephoneLien numero={telTache} /> : null}
                          {p.notes && p.notes.trim() ? <div className="tache-notes">{p.notes}</div> : null}
                        </>
                      );
                    })()}
                    <div className="tache-actions">
                      <button type="button" className="btn-action" onClick={(e) => { e.stopPropagation(); onCreateReport(p); }}>
                        <Icon name="report" size={15} /> Rapport
                      </button>
                    </div>
                  </div>
                  <span className="groupe-modifier" onClick={(e) => e.stopPropagation()}>
                    <button type="button" className="btn-action modifier" onClick={() => openEditTaskForm(p)}>
                      <Icon name="edit" size={15} /> Modifier
                    </button>
                    <button type="button" className="btn-ghost small btn-dupliquer" onClick={() => openDuplicateTaskForm(p)} aria-label="Dupliquer" title="Dupliquer">
                      <Icon name="copier" size={15} /> <span className="libelle-bouton">Dupliquer</span>
                    </button>
                    <DeleteButton onConfirm={() => onDelete(p.id)} label={<span className="libelle-bouton">Supprimer</span>} />
                  </span>
                  <button className={"pill pill-clickable " + (p.rappel ? "pill-warm" : "pill-muted")} onClick={(e) => { e.stopPropagation(); onToggleRappel(p.id); }}>
                    <Icon name="bell" size={13} /> {p.rappel ? "Rappel actif" : "Sans rappel"}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            vacancesDuJour(selectedDate).length === 0 && <p className="empty">Aucune intervention prévue ce jour-là.</p>
          )}
        </section>
      )}
    </div>
  );
}

/* ---------- Mini calendrier mensuel interactif (pastilles sur les jours avec intervention) ---------- */
function MiniCalendar({ dateCounts, dateHeures, joursVacances, selectedDate, onSelectDate }) {
  const todayIso = toLocalISODate(new Date());
  const [cursor, setCursor] = useState(() => {
    const d = new Date();
    return { year: d.getFullYear(), month: d.getMonth() };
  });

  // Si le jour sélectionné se trouve dans un autre mois (changement de date
  // automatique, notamment au passage d'un mois à l'autre), on affiche ce mois.
  useEffect(() => {
    if (!selectedDate) return;
    const [a, m] = selectedDate.split("-").map(Number);
    if (!a || !m) return;
    setCursor((c) => (c.year === a && c.month === m - 1 ? c : { year: a, month: m - 1 }));
  }, [selectedDate]);

  const firstOfMonth = new Date(cursor.year, cursor.month, 1);
  const daysInMonth = new Date(cursor.year, cursor.month + 1, 0).getDate();
  // Lundi = 0 ... Dimanche = 6
  const leadingBlanks = (firstOfMonth.getDay() + 6) % 7;

  const cells = [];
  for (let i = 0; i < leadingBlanks; i++) cells.push(null);
  for (let day = 1; day <= daysInMonth; day++) cells.push(day);

  const isoFor = (day) => {
    const mm = String(cursor.month + 1).padStart(2, "0");
    const dd = String(day).padStart(2, "0");
    return `${cursor.year}-${mm}-${dd}`;
  };

  // Code couleur selon le nombre d'interventions du jour : 1 = bleu,
  // 2 = vert, 3 = jaune, 4 ou plus = rouge.
  // La couleur traduit la charge de la journée : le nombre d'interventions,
  // mais aussi le temps qu'elles occupent. Une seule intervention à la journée
  // remplit l'agenda tout autant que quatre interventions courtes.
  const classeCharge = (count, heures) => {
    if (count >= 4 || heures >= HEURES_JOURNEE_PLEINE) return "charge-4";
    if (count === 3) return "charge-3";
    if (count === 2) return "charge-2";
    return "charge-1";
  };

  // Tous les mardis et mercredis sont marqués comme journées DAIKIN.
  const isJourneeDaikin = (day) => {
    const dow = new Date(cursor.year, cursor.month, day).getDay(); // 0=dim ... 2=mar, 3=mer
    return dow === 2 || dow === 3;
  };

  const monthLabel = firstOfMonth.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });

  const prevMonth = () => setCursor((c) => (c.month === 0 ? { year: c.year - 1, month: 11 } : { year: c.year, month: c.month - 1 }));
  const nextMonth = () => setCursor((c) => (c.month === 11 ? { year: c.year + 1, month: 0 } : { year: c.year, month: c.month + 1 }));

  return (
    <div className="card mini-calendar">
      <div className="mini-calendar-header">
        <button type="button" className="icon-btn" onClick={prevMonth} title="Mois précédent">
          <Icon name="chevronLeft" size={16} />
        </button>
        <span className="mini-calendar-title">{monthLabel}</span>
        <button type="button" className="icon-btn" onClick={nextMonth} title="Mois suivant">
          <Icon name="chevronRight" size={16} />
        </button>
      </div>
      <div className="mini-calendar-grid mini-calendar-weekdays">
        {["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"].map((d) => (
          <div key={d} className="mini-calendar-weekday">{d}</div>
        ))}
      </div>
      <div className="mini-calendar-grid">
        {cells.map((day, i) => {
          if (day === null) return <div key={"b" + i} className="mini-calendar-cell empty" />;
          const iso = isoFor(day);
          const count = dateCounts[iso] || 0;
          const heures = (dateHeures || {})[iso] || 0;
          const journeePleine = heures >= HEURES_JOURNEE_PLEINE;
          const hasTask = count > 0;
          const isToday = iso === todayIso;
          return (
            <button
              type="button"
              key={iso}
              className={
                "mini-calendar-cell clickable-day" +
                (hasTask ? " has-task " + classeCharge(count, heures) : "") +
                (isJourneeDaikin(day) ? " est-daikin" : "") +
                (joursVacances?.has(iso) ? " est-vacances" : "") +
                (isToday ? " is-today" : "") +
                (iso === selectedDate ? " is-selected" : "")
              }
              onClick={() => onSelectDate(iso)}
              title={
                (joursVacances?.has(iso) ? "Vacances — " : "") +
                (isJourneeDaikin(day) ? "Journée DAIKIN — " : "") +
                (hasTask
                  ? `${count} intervention${count > 1 ? "s" : ""}${journeePleine ? " — journée complète" : ""} — voir le détail`
                  : "Voir ce jour / ajouter une tâche")
              }
            >
              {day}
            </button>
          );
        })}
      </div>
      <div className="mini-calendar-legend">
        <span><span className="mini-calendar-ech charge-1" /> 1</span>
        <span><span className="mini-calendar-ech charge-2" /> 2</span>
        <span><span className="mini-calendar-ech charge-3" /> 3</span>
        <span><span className="mini-calendar-ech charge-4" /> 4+ ou journée pleine</span>
        <span><span className="mini-calendar-ech daikin" /> Mar/Mer (DAIKIN)</span>
        <span><span className="mini-calendar-ech vacances" /> Vacances</span>
      </div>
    </div>
  );
}

function TaskForm({ clients, onCancel, onSubmit, forceCategorie, hideRappelToggle, submitLabel, initialDate, editingTask, copieDe, joursVacances, autoriserVacances }) {
  // Modèle des champs : la tâche modifiée, ou celle qu'on duplique.
  const source = editingTask || copieDe || null;
  const [titre, setTitre] = useState(source?.titre || "");
  const [client, setClient] = useState(source?.client || "");
  const [date, setDate] = useState(source?.date || initialDate || toLocalISODate(new Date()));
  const [heure, setHeure] = useState(source?.heure && source.heure !== "—" ? source.heure : "08:30");
  const [duree, setDuree] = useState(source?.duree || "1h");
  const [rappel, setRappel] = useState(source ? !!source.rappel : true);
  // Adresse saisie à la main, utilisée uniquement pour les clients qui ne sont
  // pas encore dans le fichier (prospects) : pour les autres, on affiche
  // directement celle de leur fiche.
  const [adresse, setAdresse] = useState(source?.adresse || "");
  // Téléphone saisi à la main, pour un client qui n'est pas encore au fichier.
  const [tel, setTel] = useState(source?.tel || "");
  const [notes, setNotes] = useState(source?.notes || "");
  const [erreurTitre, setErreurTitre] = useState(false);
  // Plusieurs jours : date de fin facultative (vide = un seul jour).
  const [dateFin, setDateFin] = useState(source?.dateFin || "");
  const [vacances, setVacances] = useState(estVacances(editingTask));
  const [forcer, setForcer] = useState(false);
  const plusieursJoursPossible = !forceCategorie;
  const dateFinInvalide = !!dateFin && dateFin < date;
  // Jours de vacances touchés par cette intervention (hors la tâche elle-même).
  const conflitVacances = !vacances && joursVacances
    ? joursDeTache({ date, dateFin }).filter((j) => joursVacances.has(j) && !(estVacances(editingTask) && couvreJour(editingTask, j)))
    : [];

  const clientConnu = clients.find((c) => c.nom === client);
  // L'adresse du site l'emporte toujours ; à défaut, on retombe sur celle de la
  // fiche client.
  const adresseNavigation = (adresse && adresse.trim()) || (clientConnu && clientConnu.adresse) || "";

  const submit = () => {
    if (dateFinInvalide) return;
    if (vacances) {
      onSubmit({
        id: editingTask?.id || ("p" + Date.now()),
        titre: titre.trim() || "Vacances",
        client: "", date, dateFin: dateFin && dateFin > date ? dateFin : "",
        heure: "—", duree: "", adresse: "", tel: "", notes,
        rappel: false, fait: false, categorie: "vacances",
      });
      return;
    }
    if (!titre.trim()) { setErreurTitre(true); return; }
    // Jour de vacances : on prévient, il faut confirmer d'un second appui.
    if (conflitVacances.length > 0 && !forcer) { setForcer(true); return; }
    onSubmit({
      id: editingTask?.id || ("p" + Date.now()),
      titre: titre.trim(),
      client,
      date,
      dateFin: plusieursJoursPossible && dateFin && dateFin > date ? dateFin : "",
      heure,
      duree,
      adresse,
      tel,
      notes,
      rappel: hideRappelToggle ? true : rappel,
      fait: editingTask?.fait || false,
      categorie: estVacances(source) ? "intervention" : (source?.categorie || forceCategorie || "intervention"),
    });
  };

  const champsDates = (
    <>
      <label>{plusieursJoursPossible ? "Date de début" : "Date"}<input type="date" value={date} onChange={(e) => { setDate(e.target.value); setForcer(false); }} /></label>
      {plusieursJoursPossible && (
        <label>Date de fin <span className="hint-inline">(si plusieurs jours)</span>
          <input type="date" value={dateFin} min={date} onChange={(e) => { setDateFin(e.target.value); setForcer(false); }} />
          {dateFinInvalide && <span className="hint alerte"><Icon name="alert" size={13} /> La date de fin est avant la date de début.</span>}
          {dateFin && !dateFinInvalide && dateFin > date && <span className="hint">{joursDeTache({ date, dateFin }).length} jours, du {dateCourte(date)} au {dateCourte(dateFin)}</span>}
        </label>
      )}
    </>
  );

  if (vacances) {
    return (
      <div className="card form-card form-vacances">
        {autoriserVacances && (
          <label className="check-inline case-vacances"><input type="checkbox" checked onChange={() => setVacances(false)} /> 🌴 Vacances <span className="hint-inline">— ces jours sont bloqués dans le planning</span></label>
        )}
        <div className="form-grid">
          <label className="grid-full">Intitulé<input value={titre} onChange={(e) => setTitre(e.target.value)} placeholder="Vacances" /></label>
          {champsDates}
          <label className="grid-full">Notes
            <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Ex : Espagne, joignable par mail uniquement" />
          </label>
        </div>
        <div className="form-actions">
          <button className="btn-ghost" onClick={onCancel}>Annuler</button>
          <button className="btn-primary" onClick={submit} disabled={dateFinInvalide}>{editingTask ? "Enregistrer les modifications" : "Ajouter les vacances"}</button>
        </div>
      </div>
    );
  }

  return (
    <div className="card form-card">
      {copieDe && (
        <div className="bandeau-copie"><Icon name="copier" size={15} /> Copie de « {copieDe.titre} »{copieDe.client ? ` — ${copieDe.client}` : ""} : change la date ou l'heure, puis ajoute-la au planning.</div>
      )}
      {autoriserVacances && !copieDe && (
        <label className="check-inline case-vacances"><input type="checkbox" checked={false} onChange={() => { setVacances(true); if (!editingTask) setTitre("Vacances"); }} /> 🌴 Vacances</label>
      )}
      <div className="form-grid">
        <label>Intitulé<input value={titre} onChange={(e) => { setTitre(e.target.value); setErreurTitre(false); }} placeholder="Ex : Entretien annuel" />
          {erreurTitre && <span className="hint alerte"><Icon name="alert" size={13} /> Indique un intitulé pour pouvoir enregistrer.</span>}
        </label>
        <div className="field-col">
          Client
          <ClientSearchSelect
            clients={clients}
            value={client}
            onChange={setClient}
            placeholder="Rechercher un client existant, ou en taper un nouveau"
          />
          {clientConnu && (
            <span className="hint">
              {clientConnu.adresse ? `Adresse de la fiche : ${clientConnu.adresse}` : "Aucune adresse dans la fiche de ce client."}
            </span>
          )}
        </div>
        <div className="field-col grid-full">
          Adresse du site
          <AdresseInput
            value={adresse}
            onChange={setAdresse}
            placeholder={clientConnu && clientConnu.adresse ? "Laisser vide pour utiliser l'adresse de la fiche client" : "Adresse où se déroule l'intervention"}
          />
          <span className="hint">
            Utile pour un client professionnel chez qui vous intervenez sur le site de son propre client. C'est cette adresse qui sera ouverte dans votre application de navigation.
          </span>
          {adresseNavigation && <AdresseLien adresse={adresseNavigation} />}
        </div>

        {clientConnu ? (
          <div className="field-col">
            Téléphone
            {clientConnu.tel
              ? <TelephoneLien numero={clientConnu.tel} />
              : <span className="hint">Aucun numéro dans la fiche de ce client.</span>}
          </div>
        ) : (
          <label>Téléphone
            <input
              value={tel}
              onChange={(e) => setTel(formaterTelephone(e.target.value))}
              inputMode="tel"
              placeholder="06 00 00 00 00"
            />
            <span className="hint">Ce client n'est pas encore au fichier : notez son numéro ici.</span>
          </label>
        )}

        <label className="grid-full">Notes
          <textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Ex : code portail 1234, prévoir échelle, intervenir côté cour..."
          />
        </label>
        {champsDates}
        <label>Heure
          <select value={heure} onChange={(e) => setHeure(e.target.value)}>
            {["07:00","07:30","08:00","08:30","09:00","09:30","10:00","10:30","11:00","11:30",
              "12:00","12:30","13:00","13:30","14:00","14:30","15:00","15:30","16:00","16:30",
              "17:00","17:30","18:00","18:30","19:00","19:30"].map((h) => (
              <option key={h} value={h}>{h}</option>
            ))}
          </select>
        </label>
        <label>Durée
          <select value={duree} onChange={(e) => setDuree(e.target.value)}>
            <option value="30min">30 min</option>
            <option value="1h">1h</option>
            <option value="1h30">1h30</option>
            <option value="2h">2h</option>
            <option value="2h30">2h30</option>
            <option value="3h">3h</option>
            <option value="3h30">3h30</option>
            <option value="4h">4h</option>
            <option value="4h30">4h30</option>
            <option value="5h">5h</option>
            <option value="6h">6h</option>
            <option value="7h">7h</option>
            <option value="8h">Journée complète (8h)</option>
          </select>
        </label>
      </div>
      {!hideRappelToggle && (
        <label className="check-inline"><input type="checkbox" checked={rappel} onChange={(e) => setRappel(e.target.checked)} /> Activer un rappel</label>
      )}
      {conflitVacances.length > 0 && (
        <div className="alerte-vacances">
          🌴 Tu es en vacances {conflitVacances.length > 1 ? `ces jours-là (${conflitVacances.map(dateCourte).join(", ")})` : `le ${dateCourte(conflitVacances[0])}`}
          {forcer ? " — Appuie encore une fois pour l'enregistrer quand même." : " — Change la date, ou confirme pour l'enregistrer quand même."}
        </div>
      )}
      <div className="form-actions">
        <button className="btn-ghost" onClick={onCancel}>Annuler</button>
        <button className="btn-primary" onClick={submit} disabled={dateFinInvalide}>
          {conflitVacances.length > 0 ? (forcer ? "Confirmer quand même" : "Enregistrer malgré les vacances") : (submitLabel || (editingTask ? "Enregistrer les modifications" : copieDe ? "Ajouter la copie" : "Ajouter au planning"))}
        </button>
      </div>
    </div>
  );
}

/* ---------- Devis ---------- */
/* ---------- Regroupement par mois (Devis / Facturation) ---------- */
function parseFrDate(str) {
  if (!str) return null;
  const parts = str.split("/");
  if (parts.length !== 3) return null;
  const [d, m, y] = parts.map(Number);
  if (!d || !m || !y) return null;
  return new Date(y, m - 1, d);
}

// Comme groupByMonth, mais avec un second niveau de regroupement par jour à
// l'intérieur de chaque mois (chaque mois "repart de zéro").
function groupByMonthAndDay(items, dateField) {
  const monthGroups = {};
  const sansDate = [];
  items.forEach((it) => {
    const d = parseFrDate(it[dateField]);
    if (!d) { sansDate.push(it); return; }
    const monthKey = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
    const dayKey = monthKey + "-" + String(d.getDate()).padStart(2, "0");
    if (!monthGroups[monthKey]) monthGroups[monthKey] = { year: d.getFullYear(), month: d.getMonth(), days: {} };
    if (!monthGroups[monthKey].days[dayKey]) monthGroups[monthKey].days[dayKey] = { date: d, items: [] };
    monthGroups[monthKey].days[dayKey].items.push(it);
  });
  const monthKeys = Object.keys(monthGroups).sort().reverse();
  const result = monthKeys.map((mk) => {
    const g = monthGroups[mk];
    const dayKeys = Object.keys(g.days).sort().reverse();
    return {
      key: mk,
      label: monthLabel(g.year, g.month),
      days: dayKeys.map((dk) => {
        const dayLabelRaw = g.days[dk].date.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
        return {
          key: dk,
          label: dayLabelRaw.charAt(0).toUpperCase() + dayLabelRaw.slice(1),
          items: g.days[dk].items,
        };
      }),
    };
  });
  if (sansDate.length > 0) result.push({ key: "sans-date", label: "Sans date", days: [{ key: "sans-date-j", label: "", items: sansDate }] });
  return result;
}

function monthLabel(year, month) {
  const d = new Date(year, month, 1);
  const label = d.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function groupByMonth(items, dateField) {
  const groups = {};
  const sansDate = [];
  items.forEach((it) => {
    const d = parseFrDate(it[dateField]);
    if (!d) { sansDate.push(it); return; }
    const key = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
    (groups[key] = groups[key] || { year: d.getFullYear(), month: d.getMonth(), items: [] }).items.push(it);
  });
  const sortedKeys = Object.keys(groups).sort();
  const result = sortedKeys.map((key) => ({
    key,
    label: monthLabel(groups[key].year, groups[key].month),
    // À l'intérieur d'un mois, de la plus ancienne à la plus récente : les
    // factures qui traînent le plus remontent ainsi en tête de liste.
    items: [...groups[key].items].sort((a, b) => {
      const da = parseFrDate(a[dateField]);
      const db = parseFrDate(b[dateField]);
      if (!da || !db) return 0;
      return da - db;
    }),
  }));
  if (sansDate.length > 0) result.push({ key: "sans-date", label: "Sans date", items: sansDate });
  return result;
}

function MonthGroupedList({ items, dateField, renderItem, emptyLabel }) {
  const groups = groupByMonth(items, dateField);
  if (groups.length === 0) return <p className="empty">{emptyLabel}</p>;
  return (
    <>
      {groups.map((g) => (
        <div key={g.key} className="month-group">
          <h4 className="month-heading">{g.label}</h4>
          <ul className="list">{g.items.map(renderItem)}</ul>
        </div>
      ))}
    </>
  );
}

/* ---------- Ajout manuel d'un devis ----------
   Les devis arrivent normalement depuis un rapport d'intervention. Ce
   formulaire permet d'en saisir un directement : soit un devis à établir, soit
   un devis déjà envoyé au client et en attente de réponse. */
function DevisForm({ clients, onAjoutAFaire, onAjoutEnCours, onCancel }) {
  const [etat, setEtat] = useState("a_faire");
  const [client, setClient] = useState("");
  const [objet, setObjet] = useState("");
  const [date, setDate] = useState(toLocalISODate(new Date()));
  const [montant, setMontant] = useState("");
  const [statut, setStatut] = useState("bientot");

  const enregistrer = () => {
    if (!client.trim()) return;
    if (etat === "a_faire") {
      onAjoutAFaire({
        id: "df" + Date.now(),
        client,
        origine: objet.trim() || "Devis à établir",
        date: isoToFr(date),
      });
    } else {
      onAjoutEnCours({
        id: "de" + Date.now(),
        client,
        montant: montant.trim() ? `${montant.trim()} €` : "Montant à préciser",
        objet: objet.trim(),
        envoye: isoToFr(date),
        statut,
      });
    }
    onCancel();
  };

  return (
    <div className="card form-card">
      <div className="type-toggle">
        <button className={"toggle-btn" + (etat === "a_faire" ? " active" : "")} onClick={() => setEtat("a_faire")}>
          Devis à faire
        </button>
        <button className={"toggle-btn" + (etat === "en_cours" ? " active" : "")} onClick={() => setEtat("en_cours")}>
          Devis déjà envoyé
        </button>
      </div>

      <div className="form-grid">
        <div className="field-col">
          Client
          <ClientSearchSelect
            clients={clients}
            value={client}
            onChange={setClient}
            placeholder="Taper les premières lettres du nom, ou dérouler la liste"
          />
        </div>
        <label>{etat === "a_faire" ? "Date" : "Date d'envoi"}
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        {etat === "en_cours" && (
          <>
            <label>Montant (€, facultatif)
              <input type="number" step="0.01" min="0" value={montant} onChange={(e) => setMontant(e.target.value)} placeholder="Ex : 1250" />
            </label>
            <label>Suivi
              <select value={statut} onChange={(e) => setStatut(e.target.value)}>
                <option value="bientot">À relancer bientôt</option>
                <option value="a_relancer">À relancer maintenant</option>
                <option value="relance_faite">Relance déjà faite</option>
              </select>
            </label>
          </>
        )}
        <label className="grid-full">Objet du devis
          <textarea rows={2} value={objet} onChange={(e) => setObjet(e.target.value)} placeholder="Ex : remplacement groupe extérieur, ajout d'une unité intérieure..." />
        </label>
      </div>

      <div className="form-actions">
        <button className="btn-ghost" onClick={onCancel}>Annuler</button>
        <button className="btn-primary" onClick={enregistrer} disabled={!client.trim()} title={!client.trim() ? "Choisissez d'abord un client" : ""}>
          Ajouter le devis
        </button>
      </div>
    </div>
  );
}

function Devis({ clients, devisAFaire, devisEnCours, onCreated, onRelance, onValide, onOpenClient, onAjoutAFaire, onAjoutEnCours }) {
  const [showForm, setShowForm] = useState(false);

  return (
    <div>
      <header className="page-head row-between">
        <div>
          <h1>Devis</h1>
          <p>Devis à réaliser et devis en attente de réponse — cliquez une ligne pour voir le client</p>
        </div>
        <button className="btn-primary" onClick={() => setShowForm(!showForm)}>
          <Icon name="plus" size={16} /> Nouveau devis
        </button>
      </header>

      {showForm && (
        <DevisForm
          clients={clients}
          onAjoutAFaire={onAjoutAFaire}
          onAjoutEnCours={onAjoutEnCours}
          onCancel={() => setShowForm(false)}
        />
      )}

      <div className="grid-2">
        <section className="card">
          <h3>À faire — liés à une intervention</h3>
          <MonthGroupedList
            items={devisAFaire}
            dateField="date"
            emptyLabel="Aucun devis en attente de création."
            renderItem={(d) => (
              <li key={d.id} className="row clickable" onClick={() => onOpenClient(d.client)} title="Voir la fiche client">
                <div>
                  <div className="row-title">{nomAffiche(d.client, clients)}</div>
                  <div className="row-sub">{d.origine}</div>
                </div>
                <button className="btn-small" onClick={(e) => { e.stopPropagation(); onCreated(d.id); }}>Marquer créé</button>
              </li>
            )}
          />
        </section>

        <section className="card">
          <h3>En cours — à relancer</h3>
          <MonthGroupedList
            items={devisEnCours}
            dateField="envoye"
            emptyLabel="Aucun devis en cours."
            renderItem={(d) => (
              <li key={d.id} className="row clickable" onClick={() => onOpenClient(d.client)} title="Voir la fiche client">
                <div>
                  <div className="row-title">{nomAffiche(d.client, clients)} · {d.montant}</div>
                  <div className="row-sub">{d.objet ? d.objet + " · " : ""}Envoyé le {d.envoye}</div>
                </div>
                <div className="devis-actions">
                  {d.statut === "relance_faite" ? (
                    <span className="pill pill-ok"><Icon name="check" size={13} /> Relancé</span>
                  ) : (
                    <button className={"pill pill-clickable " + (d.statut === "a_relancer" ? "pill-alert" : "pill-warm")} onClick={(e) => { e.stopPropagation(); onRelance(d.id); }}>
                      {d.statut === "a_relancer" ? "À relancer" : "Bientôt"}
                    </button>
                  )}
                  <button className="btn-small btn-valide" onClick={(e) => { e.stopPropagation(); onValide(d.id); }} title="Le devis est accepté par le client">
                    Validé
                  </button>
                </div>
              </li>
            )}
          />
        </section>
      </div>
    </div>
  );
}

// Les montants sont stockés sous forme de texte ("120 €", "1 200,50 €" ou
// "À chiffrer" quand le rapport n'en comportait pas) : on en extrait la valeur
// numérique, et on ignore ce qui n'en contient aucune.
function montantEnNombre(texte) {
  if (!texte) return null;
  const nettoye = String(texte).replace(/\s/g, "").replace(",", ".").replace(/[^0-9.]/g, "");
  const valeur = parseFloat(nettoye);
  return isNaN(valeur) ? null : valeur;
}

function formatEuros(valeur) {
  return valeur.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
}

/* ---------- Facturation ---------- */
// Date d'une ligne de facturation. On s'appuie d'abord sur le champ prévu pour
// ça ; s'il manque ou n'est pas lisible (lignes créées par d'anciennes versions
// du logiciel), on récupère la date affichée dans le libellé de l'intervention.
function dateFacture(f) {
  const directe = parseFrDate(f.date);
  if (directe) return directe;
  const trouvee = String(f.intervention || "").match(/(\d{2})\/(\d{2})\/(\d{4})/);
  if (trouvee) return new Date(Number(trouvee[3]), Number(trouvee[2]) - 1, Number(trouvee[1]));
  return null;
}

// De la plus ancienne à la plus récente ; les lignes sans date exploitable
// ferment la marche plutôt que de se glisser n'importe où.
function trierParDate(liste) {
  return [...liste].sort((a, b) => {
    const da = dateFacture(a);
    const db = dateFacture(b);
    if (!da && !db) return 0;
    if (!da) return 1;
    if (!db) return -1;
    return da - db;
  });
}

// Pastille « Payée » : un appui permet de la repasser en impayée (erreur de
// saisie), après confirmation.
function PastillePayee({ onImpayer, avecIcone = false }) {
  if (!onImpayer) return <span className="pill pill-ok">{avecIcone && <Icon name="check" size={13} />} Payée</span>;
  return (
    <button
      type="button"
      className="pill pill-ok pill-clickable"
      title="Marquée payée par erreur ? Appuie pour la repasser en impayée"
      onClick={(e) => {
        e.stopPropagation();
        if (window.confirm("Cette facture n'est pas payée ?\n\nElle repasse dans les factures impayées.")) onImpayer();
      }}
    >
      {avecIcone && <Icon name="check" size={13} />} Payée
    </button>
  );
}


/* ---------- SumUp (terminal Solo) ----------
   « Encaisser par CB » envoie le montant TTC d'une facture au Solo (fonction
   Supabase « sumup ») ; l'application suit le paiement et passe la facture en
   « payée » dès qu'il est accepté. Le rapprochement compare les paiements
   SumUp aux factures pour repérer ceux qui ne correspondent à aucune. */
async function appelerSumup(action, extra = {}) {
  const { data, error } = await invoquerFonction("sumup", { action, ...extra });
  if (error) {
    let detail = error.message;
    try {
      if (error.context && typeof error.context.json === "function") {
        if (error.context.status === 404) detail = "La fonction « sumup » n'est pas encore déployée dans Supabase.";
        else { const b = await error.context.json(); if (b?.error) detail = b.error; }
      }
    } catch (_e) { /* corps illisible */ }
    throw new Error(detail);
  }
  if (!data?.ok) throw new Error(data?.error || "Réponse SumUp invalide.");
  return data;
}

// Montant TTC d'une ligne de facturation (montant HT + TVA du rapport).
function ttcFacturation(f, reports, settings) {
  const ht = montantEnNombre(f?.montant);
  if (ht === null) return null;
  const r = (reports || []).find((x) => x.id === f.reportId);
  const code = codeTvaPennylane(r?.tva || settings?.pennylane?.tvaParDefaut) || "FR_200";
  const taux = TAUX_TVA_CODE[code] ?? 20;
  return Math.round(ht * (1 + taux / 100) * 100) / 100;
}
const eurosFr = (n) => (Number(n) || 0).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";

/* SumUp Terminal (Android) : il ne reçoit pas les montants envoyés par
   l'application (la Cloud API ne vise que le Solo). L'appli affiche le
   montant à taper sur le terminal, puis retrouve toute seule le paiement
   correspondant dans l'historique SumUp et passe la facture en payée. */
function EncaisserTerminal({ item, ttc, client, codesDejaRelies = [], onFermer, onPaye }) {
  const [montant, setMontant] = useState(ttc != null ? String(ttc.toFixed(2)).replace(".", ",") : "");
  const [etat, setEtat] = useState("saisie"); // saisie | recherche | trouve | introuvable | erreur
  const [message, setMessage] = useState("");
  const [trouve, setTrouve] = useState(null);
  const suivi = useRef({ actif: false });
  const debut = useRef(Date.now());
  useEffect(() => () => { suivi.current.actif = false; }, []);
  const valeur = () => Number(String(montant).replace(/\s/g, "").replace(",", "."));

  const chercher = async (depuisClic) => {
    if (!suivi.current.actif) return;
    try {
      const r = await appelerSumup("transactions", { jours: 1 });
      if (!suivi.current.actif) return;
      const cible = valeur();
      const t = (r.transactions || [])
        .filter((x) => /SUCCESSFUL|PAID_OUT/i.test(x.statut) && (x.type || "PAYMENT") === "PAYMENT"
          && Math.abs(Number(x.montant) - cible) < 0.01
          && new Date(x.date).getTime() >= debut.current - 10 * 60 * 1000
          && !codesDejaRelies.includes(x.code))
        .sort((a, b) => new Date(b.date) - new Date(a.date))[0];
      if (t) {
        suivi.current.actif = false;
        setTrouve(t); setEtat("trouve");
        onPaye({ clientTransactionId: t.client_transaction_id || "", code: t.code || "", montant: t.montant, date: t.date, carte: t.carte || "", terminal: true });
        return;
      }
    } catch (e) { setMessage(String(e?.message || e)); }
    if (Date.now() - depuisClic > 3 * 60 * 1000) { suivi.current.actif = false; setEtat("introuvable"); return; }
    setTimeout(() => chercher(depuisClic), 4000);
  };
  const lancer = () => {
    if (!Number.isFinite(valeur()) || valeur() <= 0) { setMessage("Montant invalide."); return; }
    setMessage(""); setEtat("recherche"); suivi.current.actif = true; chercher(Date.now());
  };
  const payeeSansAttendre = () => {
    suivi.current.actif = false;
    onPaye({ clientTransactionId: "", code: "", montant: valeur(), date: new Date().toISOString(), carte: "", terminal: true, aRelier: true });
    setEtat("trouve"); setTrouve(null);
  };

  return (
    <Fenetre titre="Encaisser par CB" sousTitre={`${client} · ${item.intervention || ""}`} icone="invoice" onClose={onFermer}>
      <div className="encaisser-cb">
        {etat === "saisie" && (
          <>
            <label className="encaisser-montant">Montant TTC à taper sur le terminal
              <input inputMode="decimal" value={montant} onChange={(e) => setMontant(e.target.value)} />
            </label>
            <p className="hint">Facture : {item.montant} HT{ttc != null ? ` — ${eurosFr(ttc)} TTC` : ""}. Modifiable pour un acompte ou un paiement partiel.</p>
            <ol className="encaisser-etapes">
              <li>Tape <strong>{eurosFr(valeur() || 0)}</strong> sur ton SumUp Terminal.</li>
              <li>Fais payer le client.</li>
              <li>Touche « Le client a payé » : l'appli retrouve le paiement toute seule.</li>
            </ol>
            {message && <div className="error">{message}</div>}
            <button type="button" className="btn-primary encaisser-bouton" onClick={lancer}><Icon name="check" size={16} /> Le client a payé</button>
          </>
        )}
        {etat === "recherche" && (
          <>
            <div className="encaisser-etat encaisser-attente">
              <span className="encaisser-montant-grand">{eurosFr(valeur())}</span>
              Je cherche ce paiement dans ton compte SumUp…
            </div>
            <div className="assistant-attente-points"><span /><span /><span /></div>
            {message && <p className="hint">{message}</p>}
            <button type="button" className="btn-ghost" onClick={payeeSansAttendre}>Marquer payée sans attendre</button>
          </>
        )}
        {etat === "introuvable" && (
          <>
            <div className="error">Aucun paiement de {eurosFr(valeur())} trouvé chez SumUp depuis l'ouverture de cette fenêtre.</div>
            <p className="hint">Vérifie le montant tapé sur le terminal. Tu peux relancer la recherche, ou marquer la facture payée : le paiement sera relié plus tard avec « Rapprocher les paiements ».</p>
            <button type="button" className="btn-primary" onClick={lancer}>Chercher encore</button>
            <button type="button" className="btn-ghost" onClick={payeeSansAttendre}>Marquer payée quand même</button>
          </>
        )}
        {etat === "trouve" && (
          <>
            <div className="encaisser-etat encaisser-ok"><Icon name="check" size={28} /> {trouve ? `Paiement retrouvé — ${eurosFr(trouve.montant)}` : "Facture marquée payée"}</div>
            {trouve && <p className="hint">Transaction SumUp {trouve.code}{trouve.carte ? ` · ${trouve.carte}` : ""}. La facture est passée en « payée ».</p>}
            {!trouve && <p className="hint">Le paiement SumUp sera relié plus tard avec « Rapprocher les paiements ».</p>}
            <button type="button" className="btn-primary" onClick={onFermer}>Fermer</button>
          </>
        )}
      </div>
    </Fenetre>
  );
}

function EncaisserCB({ item, ttc, client, onFermer, onPaye }) {
  const [montant, setMontant] = useState(ttc != null ? String(ttc.toFixed(2)).replace(".", ",") : "");
  const [etat, setEtat] = useState("saisie"); // saisie | envoi | attente | accepte | refuse | erreur
  const [message, setMessage] = useState("");
  const suivi = useRef({ id: null, lecteur: null, actif: false });
  useEffect(() => () => { suivi.current.actif = false; }, []);

  const suivre = async (debut) => {
    if (!suivi.current.actif) return;
    try {
      const r = await appelerSumup("statut", { client_transaction_id: suivi.current.id });
      if (!suivi.current.actif) return;
      if (r.etat === "accepte") {
        suivi.current.actif = false;
        setEtat("accepte");
        onPaye({
          clientTransactionId: suivi.current.id, code: r.transaction?.code || "",
          montant: r.transaction?.montant || Number(String(montant).replace(",", ".")), date: r.transaction?.date || new Date().toISOString(),
          carte: r.transaction?.carte || "",
        });
        return;
      }
      if (r.etat === "refuse") { suivi.current.actif = false; setEtat("refuse"); setMessage("Paiement refusé ou annulé sur le terminal."); return; }
    } catch (_e) { /* réseau : on réessaie */ }
    if (Date.now() - debut > 4 * 60 * 1000) { suivi.current.actif = false; setEtat("erreur"); setMessage("Pas de réponse du terminal depuis 4 minutes. Vérifie sur le Solo si le paiement est passé, puis utilise « Rapprocher » dans la Facturation."); return; }
    setTimeout(() => suivre(debut), 2500);
  };

  const envoyer = async () => {
    const valeur = Number(String(montant).replace(/\s/g, "").replace(",", "."));
    if (!Number.isFinite(valeur) || valeur <= 0) { setMessage("Montant invalide."); return; }
    setEtat("envoi"); setMessage("");
    try {
      const nom = String(client || "").slice(0, 60);
      const r = await appelerSumup("encaisser", { montant: valeur, description: `${nom} — ${item.intervention || "Intervention"}`.slice(0, 120) });
      suivi.current = { id: r.client_transaction_id, lecteur: r.lecteur_id, actif: true };
      setEtat("attente");
      setTimeout(() => suivre(Date.now()), 3000);
    } catch (e) { setEtat("erreur"); setMessage(String(e?.message || e)); }
  };

  const annuler = async () => {
    suivi.current.actif = false;
    try { await appelerSumup("annuler", { lecteur_id: suivi.current.lecteur }); } catch (_e) { /* ignoré */ }
    setEtat("saisie"); setMessage("Encaissement annulé.");
  };

  return (
    <Fenetre titre="Encaisser par CB" sousTitre={`${client} · ${item.intervention || ""}`} icone="invoice" onClose={etat === "attente" || etat === "envoi" ? () => {} : onFermer}>
      <div className="encaisser-cb">
        {(etat === "saisie" || etat === "erreur" || etat === "refuse") && (
          <>
            <label className="encaisser-montant">Montant TTC à encaisser
              <input inputMode="decimal" value={montant} onChange={(e) => setMontant(e.target.value)} />
            </label>
            <p className="hint">Montant de la facture : {item.montant} HT{ttc != null ? ` — ${eurosFr(ttc)} TTC` : ""}. Tu peux le modifier (acompte, paiement partiel).</p>
            {message && <div className={etat === "saisie" ? "hint" : "error"}>{message}</div>}
            <button type="button" className="btn-primary encaisser-bouton" onClick={envoyer}><Icon name="send" size={16} /> {etat === "saisie" ? "Envoyer au terminal" : "Réessayer"}</button>
          </>
        )}
        {etat === "envoi" && <p className="encaisser-etat">Envoi au terminal…</p>}
        {etat === "attente" && (
          <>
            <div className="encaisser-etat encaisser-attente">
              <span className="encaisser-montant-grand">{eurosFr(Number(String(montant).replace(",", ".")))}</span>
              Le montant est sur le Solo : fais présenter la carte au client.
            </div>
            <div className="assistant-attente-points"><span /><span /><span /></div>
            <button type="button" className="btn-ghost" onClick={annuler}>Annuler l'encaissement</button>
          </>
        )}
        {etat === "accepte" && (
          <>
            <div className="encaisser-etat encaisser-ok"><Icon name="check" size={28} /> Paiement accepté — {eurosFr(Number(String(montant).replace(",", ".")))}</div>
            <p className="hint">La facture est passée en « payée ».</p>
            <button type="button" className="btn-primary" onClick={onFermer}>Fermer</button>
          </>
        )}
      </div>
    </Fenetre>
  );
}

/* Rapprochement : paiements SumUp des 30 derniers jours face aux factures.
   - déjà reliés à une facture (encaissés depuis l'application) ;
   - même montant TTC qu'une facture non payée → proposition d'association ;
   - les autres « ne correspondent à aucune facture ». */
function RapprochementSumup({ facturation, reports, settings, clients, onAssocier }) {
  const [etat, setEtat] = useState({ chargement: false, erreur: "", liste: null });
  // Paiements que l'utilisateur a écartés (« Ignorer ») : gardés sur l'appareil.
  const [ignores, setIgnores] = useState(() => lireStockage("techni-pac-sumup-ignores", []) || []);
  const ignorer = (code) => { const l = [...new Set([...ignores, code])].slice(-500); setIgnores(l); ecrireStockage("techni-pac-sumup-ignores", l); };
  const charger = async () => {
    setEtat({ chargement: true, erreur: "", liste: null });
    try { const r = await appelerSumup("transactions", { jours: 30 }); setEtat({ chargement: false, erreur: "", liste: r.transactions || [] }); }
    catch (e) { setEtat({ chargement: false, erreur: String(e?.message || e), liste: null }); }
  };
  const paiements = (etat.liste || []).filter((t) => /SUCCESSFUL|PAID_OUT/i.test(t.statut) && (t.type || "PAYMENT") === "PAYMENT");
  const relie = (t) => facturation.find((f) => f.paiementCB && ((t.client_transaction_id && f.paiementCB.clientTransactionId === t.client_transaction_id) || (t.code && f.paiementCB.code === t.code)));
  const dateFacture = (f) => { const m = String(f.date || "").match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/); return m ? new Date(+m[3], +m[2] - 1, +m[1]) : null; };
  /* Une facture n'est proposée que si : même montant TTC, pas déjà reliée à
     un paiement CB, et paiement entre 7 jours avant et 45 jours après la
     date de la facture. Ce n'est qu'une proposition : un même montant peut
     venir d'un virement, c'est l'utilisateur qui confirme. */
  const candidates = (t) => facturation.filter((f) => {
    if (f.paiementCB?.code) return false;
    const ttc = ttcFacturation(f, reports, settings);
    if (ttc == null || Math.abs(ttc - t.montant) >= 0.01) return false;
    const df = dateFacture(f); if (!df) return true;
    const ecart = (new Date(t.date) - df) / 86400000;
    return ecart >= -7 && ecart <= 45;
  });
  const orphelins = paiements.filter((t) => !relie(t) && !ignores.includes(t.code));
  const sansFacture = orphelins.filter((t) => !candidates(t).length);
  const nbIgnores = paiements.filter((t) => !relie(t) && ignores.includes(t.code)).length;
  const dateFr = (d) => { const x = new Date(d); return isNaN(x) ? "" : x.toLocaleDateString("fr-FR") + " " + x.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }); };
  return (
    <section className="card">
      <h3>Paiements CB SumUp</h3>
      <p className="hint">Compare les paiements encaissés sur le terminal ces 30 derniers jours avec tes factures. Les factures proposées ont le même montant TTC : vérifie avant de confirmer, un même montant peut venir d'un virement.</p>
      <button type="button" className="btn-ghost small" onClick={charger} disabled={etat.chargement}><Icon name="sync" size={13} /> {etat.chargement ? "Vérification…" : etat.liste ? "Actualiser" : "Rapprocher les paiements"}</button>
      {etat.erreur && <div className="error mt">{etat.erreur}</div>}
      {etat.liste && (
        <div className="sumup-rappro">
          <p className="sumup-bilan">
            {paiements.length} paiement{paiements.length > 1 ? "s" : ""} CB · {paiements.length - orphelins.length - nbIgnores} relié{paiements.length - orphelins.length - nbIgnores > 1 ? "s" : ""} à une facture
            {" · "}<strong className={sansFacture.length ? "texte-alerte" : ""}>{sansFacture.length} sans facture</strong>
            {nbIgnores > 0 && <> · {nbIgnores} ignoré{nbIgnores > 1 ? "s" : ""} <button type="button" className="btn-lien" onClick={() => { setIgnores([]); ecrireStockage("techni-pac-sumup-ignores", []); }}>(réafficher)</button></>}
          </p>
          {orphelins.length === 0 && <p className="hint">Tous les paiements correspondent à une facture.</p>}
          <ul className="list">
            {orphelins.map((t) => {
              const cands = candidates(t);
              return (
                <li key={t.id || t.code} className="row rappro-ligne">
                  <div className="rappro-corps">
                    <div className="row-title">{eurosFr(t.montant)} · {dateFr(t.date)}</div>
                    <div className="row-sub">
                      {t.code ? `Transaction ${t.code}` : "Paiement CB"}{t.carte ? ` · ${t.carte}` : ""}
                      {!cands.length && <span className="pill pill-alert">Aucune facture correspondante</span>}
                    </div>
                    {cands.length > 0 && (
                      <div className="row-sub">
                        <span className="hint">Même montant que :</span>
                        {cands.slice(0, 3).map((f) => (
                          <button key={f.id} className="btn-ghost small" title={f.payee ? "Facture déjà marquée payée : la relie simplement à ce paiement CB" : "Passe cette facture en payée par CB"}
                            onClick={() => { if (window.confirm(`Relier ce paiement CB de ${eurosFr(t.montant)} du ${dateFr(t.date)} à la facture de ${nomAffiche(f.client, clients)} (${f.date}) ?${f.payee ? "" : "\n\nElle passera en « payée »."}`)) onAssocier(f.id, { clientTransactionId: t.client_transaction_id, code: t.code, montant: t.montant, date: t.date, carte: t.carte }); }}>
                            {nomAffiche(f.client, clients)} ({f.date}){f.payee ? " · déjà payée" : ""}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="row-actions">
                    <button type="button" className="btn-ghost small" title="Ne plus afficher ce paiement" onClick={() => ignorer(t.code)}>Ignorer</button>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}


/* Rapprochement bancaire des versements SumUp — APERÇU (lecture seule).
   Pour chaque versement SumUp : la transaction bancaire correspondante dans
   Pennylane (montant, date, libellé « SumUp ») et les factures dont les
   paiements CB composent ce versement. Rien n'est modifié dans Pennylane. */
async function appelerPennylaneSync(action, payload = {}) {
  const { data, error } = await invoquerFonction("pennylane-sync", { action, payload });
  if (error) {
    let detail = error.message;
    try { if (error.context && typeof error.context.json === "function") { const b = await error.context.json(); if (b?.error) detail = b.error; } } catch (_e) { /* */ }
    throw new Error(detail);
  }
  if (!data?.ok) throw new Error(data?.error || "Réponse Pennylane invalide.");
  return data.result;
}
const ecartJours = (a, b) => (new Date(a) - new Date(b)) / 86400000;

function RapprochementBancaireApercu({ facturation, clients }) {
  const [etat, setEtat] = useState({ chargement: false, erreur: "", res: null });
  const charger = async () => {
    setEtat({ chargement: true, erreur: "", res: null });
    try {
      const droits = await appelerPennylaneSync("droits").catch((e) => ({ erreur: String(e?.message || e) }));
      const scopes = droits?.scopes || [];
      const lectureTransactions = scopes.some((x) => /^transactions:(readonly|all)$/.test(x));
      const { versements } = await appelerSumup("versements", { jours: 45 });
      let transactions = [], erreurTx = "";
      if (lectureTransactions || !scopes.length) {
        try { transactions = (await appelerPennylaneSync("transactions_bancaires", { depuis: new Date(Date.now() - 50 * 86400000).toISOString() })).transactions || []; }
        catch (e) { erreurTx = String(e?.message || e); }
      }
      setEtat({ chargement: false, erreur: "", res: { droits, scopes, lectureTransactions, versements: versements || [], transactions, erreurTx } });
    } catch (e) { setEtat({ chargement: false, erreur: String(e?.message || e), res: null }); }
  };
  const res = etat.res;
  const prises = new Set();
  const lignes = (res?.versements || []).map((v) => {
    const candidats = [v.montant - v.frais - v.deductions, v.montant - v.deductions, v.montant].map((n) => Math.round(n * 100) / 100);
    const tx = (res.transactions || [])
      .filter((t) => !prises.has(t.id) && t.montant > 0 && candidats.some((c) => Math.abs(t.montant - c) < 0.01) && ecartJours(t.date, v.date) >= -2 && ecartJours(t.date, v.date) <= 6)
      .sort((a, b) => (/sum\s*up/i.test(b.libelle) ? 1 : 0) - (/sum\s*up/i.test(a.libelle) ? 1 : 0) || Math.abs(ecartJours(a.date, v.date)) - Math.abs(ecartJours(b.date, v.date)))[0] || null;
    if (tx) prises.add(tx.id);
    const factures = facturation.filter((f) => f.paiementCB?.code && v.transactions.includes(f.paiementCB.code));
    const sansFacture = v.transactions.filter((c) => !factures.some((f) => f.paiementCB.code === c));
    return { v, tx, factures, sansFacture };
  });
  const dateFr = (d) => { const x = new Date(d); return isNaN(x) ? d : x.toLocaleDateString("fr-FR"); };
  return (
    <section className="card">
      <h3>Rapprochement bancaire des versements SumUp <span className="pill pill-muted">Aperçu</span></h3>
      <p className="hint">Montre, pour chaque versement SumUp, la transaction bancaire trouvée dans Pennylane et les factures qu'elle réglera. <strong>Rien n'est modifié</strong> pour l'instant.</p>
      <button type="button" className="btn-ghost small" onClick={charger} disabled={etat.chargement}><Icon name="sync" size={13} /> {etat.chargement ? "Recherche…" : res ? "Actualiser" : "Voir l'aperçu"}</button>
      {etat.erreur && <div className="error mt">{etat.erreur}</div>}
      {res && (
        <div className="mt">
          {res.droits?.erreur && <div className="error">Clé Pennylane : {res.droits.erreur}</div>}
          {!res.droits?.erreur && (
            <p className={res.lectureTransactions ? "hint" : "error"}>
              {res.lectureTransactions
                ? "✔ La clé Pennylane peut lire les transactions bancaires."
                : res.scopes.length
                  ? "La clé Pennylane ne peut pas lire les transactions bancaires : il faut une clé avec « Transactions » (lecture) coché."
                  : "Droits de la clé Pennylane non communiqués : essai de lecture des transactions."}
              {res.scopes.length > 0 && <span className="sumup-scopes"> Droits : {res.scopes.join(", ")}</span>}
            </p>
          )}
          {res.erreurTx && <div className="error">Transactions bancaires illisibles : {res.erreurTx}</div>}
          {!res.versements.length && <p className="hint">Aucun versement SumUp ces 45 derniers jours.</p>}
          <ul className="list">
            {lignes.map(({ v, tx, factures, sansFacture }) => (
              <li key={v.date + v.reference} className="row rappro-ligne">
                <div className="rappro-corps">
                  <div className="row-title">Versement du {dateFr(v.date)} — {eurosFr(v.montant)}{v.frais ? ` (commission ${eurosFr(v.frais)})` : ""}</div>
                  <div className="row-sub">
                    {tx
                      ? <span className="pill pill-ok">Banque : {dateFr(tx.date)} · {tx.libelle || "transaction"} · {eurosFr(tx.montant)}</span>
                      : <span className="pill pill-todo">Transaction bancaire pas encore trouvée dans Pennylane</span>}
                  </div>
                  <div className="row-sub">
                    {v.transactions.length} paiement{v.transactions.length > 1 ? "s" : ""} :{" "}
                    {factures.map((f) => (
                      <span key={f.id} className={"pill " + (f.pennylaneInvoiceId ? "pill-muted" : "pill-alert")} title={f.pennylaneInvoiceId ? "Facture Pennylane n° " + f.pennylaneInvoiceId : "Pas de facture Pennylane liée"}>
                        {nomAffiche(f.client, clients)} {f.montant}{f.pennylaneInvoiceId ? "" : " (pas dans Pennylane)"}
                      </span>
                    ))}
                    {sansFacture.length > 0 && <span className="pill pill-alert">{sansFacture.length} paiement{sansFacture.length > 1 ? "s" : ""} sans facture ({sansFacture.join(", ")})</span>}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function ReglagesSumup({ mode = "terminal", onMode = () => {} }) {
  const [etat, setEtat] = useState({ chargement: false, erreur: "", infos: null });
  const [code, setCode] = useState("");
  const [appairage, setAppairage] = useState("");
  const verifier = async () => {
    setEtat({ chargement: true, erreur: "", infos: null });
    try { setEtat({ chargement: false, erreur: "", infos: await appelerSumup("etat") }); }
    catch (e) { setEtat({ chargement: false, erreur: String(e?.message || e), infos: null }); }
  };
  const appairer = async () => {
    setAppairage("envoi");
    try { await appelerSumup("appairer", { code, nom: "Solo RCLIM" }); setCode(""); setAppairage("ok"); verifier(); }
    catch (e) { setAppairage(String(e?.message || e)); }
  };
  const infos = etat.infos;
  return (
    <section className="card">
      <h3>Terminal SumUp</h3>
      <div className="segmented mt">
        <button type="button" className={mode === "terminal" ? "active" : ""} onClick={() => onMode("terminal")}>SumUp Terminal (Android)</button>
        <button type="button" className={mode === "solo" ? "active" : ""} onClick={() => onMode("solo")}>SumUp Solo</button>
      </div>
      <p className="hint">
        {mode === "solo"
          ? "« Encaisser par CB » envoie le montant TTC directement sur le Solo (à appairer ci-dessous)."
          : "« Encaisser par CB » affiche le montant TTC à taper sur le terminal, puis retrouve tout seul le paiement dans ton compte SumUp et passe la facture en payée. Pas d'appairage nécessaire."}
      </p>
      <button type="button" className="btn-ghost small" onClick={verifier} disabled={etat.chargement}><Icon name="sync" size={13} /> {etat.chargement ? "Vérification…" : "Vérifier la connexion"}</button>
      {etat.erreur && <div className="error mt">{etat.erreur}</div>}
      {infos && !infos.configure && <p className="hint mt">SumUp n'est pas encore relié : ajoute le secret SUMUP_API_KEY dans Supabase (Edge Functions → Secrets).</p>}
      {infos?.configure && (
        <div className="mt">
          {infos.code_marchand && <p className="hint">Compte SumUp reconnu (code marchand {infos.code_marchand}).</p>}
          {infos.lecteurs.length ? (
            <ul className="list">
              {infos.lecteurs.map((l) => (
                <li key={l.id} className="row"><div><div className="row-title">{l.nom}</div><div className="row-sub">{[l.modele, l.etat || l.statut, l.batterie != null ? `batterie ${l.batterie} %` : "", l.connexion].filter(Boolean).join(" · ")}</div></div></li>
              ))}
            </ul>
          ) : <p className="hint">{mode === "solo" ? "Clé SumUp reconnue, mais aucun Solo appairé." : "Clé SumUp reconnue : tout est prêt pour encaisser avec ton SumUp Terminal."}</p>}
          {mode === "solo" && <><div className="sumup-appairage">
            <label>Code d'appairage du Solo
              <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="Ex : 4F7K2Q9P" maxLength={9} />
            </label>
            <button type="button" className="btn-small" onClick={appairer} disabled={code.trim().length < 8 || appairage === "envoi"}>{appairage === "envoi" ? "Appairage…" : "Appairer"}</button>
          </div>
          <p className="hint">Sur le Solo : déconnecte-toi (menu → Paramètres → À propos → Déconnexion), puis menu → Connexions → API → Connecter. Le code s'affiche 5 minutes.</p>
          {appairage === "ok" && <p className="hint">Terminal appairé.</p>}
          {appairage && appairage !== "ok" && appairage !== "envoi" && <div className="error">{appairage}</div>}
          </>}
        </div>
      )}
    </section>
  );
}

function Facturation({ clients, facturation, onFacturer, onPayer, onImpayer, onSyncPennylane, onRetryPennylane, onDeleteFacturation, onOpenClient, reports = [], settings = null, onPayeCB }) {
  const [aEncaisser, setAEncaisser] = useState(null);
  const boutonCB = (f) => (!f.payee && montantEnNombre(f.montant) !== null && onPayeCB ? (
    <button className="btn-small btn-cb" onClick={(e) => { e.stopPropagation(); setAEncaisser(f); }} title="Envoyer le montant TTC sur le terminal SumUp">
      <Icon name="invoice" size={13} /> Encaisser par CB
    </button>
  ) : null);
  const aFacturer = trierParDate(facturation.filter((f) => !f.facture));
  const impayees = trierParDate(facturation.filter((f) => f.facture && !f.payee));
  const payees = trierParDate(facturation.filter((f) => f.facture && f.payee));
  const totalImpayees = impayees.reduce((somme, f) => somme + (montantEnNombre(f.montant) || 0), 0);
  const impayeesSansMontant = impayees.filter((f) => montantEnNombre(f.montant) === null).length;
  const totalPayees = payees.reduce((somme, f) => somme + (montantEnNombre(f.montant) || 0), 0);
  const payeesSansMontant = payees.filter((f) => montantEnNombre(f.montant) === null).length;

  return (
    <div>
      <header className="page-head">
        <h1>Facturation</h1>
        <p>Interventions terminées à facturer, factures impayées et payées — cliquez une ligne pour voir le client</p>
      </header>

      <section className="card">
        <h3>À facturer</h3>
        <MonthGroupedList
          items={aFacturer}
          dateField="date"
          emptyLabel="Tout est facturé."
          renderItem={(f) => (
            <li key={f.id} className="row clickable" onClick={() => onOpenClient(f.client)} title="Voir la fiche client">
              <div>
                <div className="row-title">{nomAffiche(f.client, clients)} · {f.montant}</div>
                <div className="row-sub">
                  {f.intervention}
                  {f.pennylaneStatus === "erreur" && (
                    <span className="pill pill-alert pennylane-error-pill" title={f.pennylaneError}>
                      <Icon name="alert" size={11} /> Échec envoi Pennylane
                    </span>
                  )}
                  {f.pennylaneAvertissement && (
                    <span className="pill pill-todo pennylane-error-pill" title={f.pennylaneAvertissement}>
                      <Icon name="alert" size={11} /> Fiche client non retrouvée
                    </span>
                  )}
                </div>
              </div>
              <div className="row-actions">
                {!f.pennylaneInvoiceId && (
                  <button className="btn-ghost small" onClick={(e) => { e.stopPropagation(); onRetryPennylane(f.id); }} title="Retenter l'envoi automatique vers Pennylane">
                    <Icon name="sync" size={13} /> Réessayer Pennylane
                  </button>
                )}
                {f.pennylaneInvoiceId && (
                  <button
                    className="btn-ghost small"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (window.confirm("Renvoyer cette facture vers Pennylane ?\n\nLe brouillon actuel y sera supprimé et remplacé par une nouvelle facture, avec la fiche client à jour. Impossible si la facture a déjà été finalisée dans Pennylane.")) onRetryPennylane(f.id, { renvoi: true });
                    }}
                    title="Supprime le brouillon dans Pennylane et le recrée avec la fiche client à jour"
                  >
                    <Icon name="sync" size={13} /> {f.pennylaneStatus === "envoi" ? "Envoi…" : "Renvoyer vers Pennylane"}
                  </button>
                )}
                {boutonCB(f)}
                {f.payee && <span className="pill pill-ok" title={f.paiementCB ? `Payé par CB${f.paiementCB.code ? " — " + f.paiementCB.code : ""}` : "Payée"}>Payée{f.paiementCB ? " CB" : ""}</span>}
                <button className="btn-small" onClick={(e) => { e.stopPropagation(); onFacturer(f.id); }}>Marquer facturé</button>
                <span className="row-delete-hover" onClick={(e) => e.stopPropagation()}><DeleteButton onConfirm={() => onDeleteFacturation(f.id)} label="" /></span>
              </div>
            </li>
          )}
        />
      </section>

      <section className="card">
        <h3>Facturées — impayées</h3>
        <MonthGroupedList
          items={impayees}
          dateField="date"
          emptyLabel="Aucune facture en attente de paiement."
          renderItem={(f) => (
            <li key={f.id} className="row clickable" onClick={() => onOpenClient(f.client)} title="Voir la fiche client">
              <div>
                <div className="row-title">{nomAffiche(f.client, clients)} · {f.montant}</div>
                <div className="row-sub">
                  {f.intervention}
                  {f.pennylaneInvoiceId && <span className="pill pill-pennylane">Pennylane</span>}
                  {(f.pennylaneStatus === "verification" || f.pennylaneStatus === "envoi") && (
                    <span className="pill pill-muted">{f.pennylaneStatus === "envoi" ? "Envoi vers Pennylane…" : "Vérification…"}</span>
                  )}
                  {f.pennylaneStatus === "erreur" && (
                    <span className="pill pill-alert pennylane-error-pill" title={f.pennylaneError}>
                      <Icon name="alert" size={11} /> Correction Pennylane impossible
                    </span>
                  )}
                </div>
              </div>
              <div className="row-actions">
                {f.pennylaneInvoiceId && (
                  <button className="icon-btn" title="Mettre à jour depuis Pennylane (et l'y remettre si elle a été supprimée)" onClick={(e) => { e.stopPropagation(); onSyncPennylane(f.id); }}>
                    <Icon name="sync" size={14} />
                  </button>
                )}
                {!f.pennylaneInvoiceId && (
                  <button className="btn-ghost small" onClick={(e) => { e.stopPropagation(); onRetryPennylane(f.id); }} title="Retenter l'envoi automatique vers Pennylane">
                    <Icon name="sync" size={13} /> Réessayer Pennylane
                  </button>
                )}
                {boutonCB(f)}
                <button className="pill pill-clickable pill-alert" onClick={(e) => { e.stopPropagation(); onPayer(f.id); }}>Marquer payée</button>
                <span className="row-delete-hover" onClick={(e) => e.stopPropagation()}><DeleteButton onConfirm={() => onDeleteFacturation(f.id)} label="" /></span>
              </div>
            </li>
          )}
        />
        {impayees.length > 0 && (
          <div className="total-ligne">
            <span>Total impayé</span>
            <strong>{formatEuros(totalImpayees)} HT</strong>
            {impayeesSansMontant > 0 && (
              <span className="hint">
                ({impayeesSansMontant} facture{impayeesSansMontant > 1 ? "s" : ""} sans montant, non comptée{impayeesSansMontant > 1 ? "s" : ""})
              </span>
            )}
          </div>
        )}
      </section>

      {payees.length > 0 && (
        <section className="card">
          <h3>Facturées — payées</h3>
          <MonthGroupedList
            items={payees}
            dateField="date"
            emptyLabel=""
            renderItem={(f) => (
              <li key={f.id} className="row clickable" onClick={() => onOpenClient(f.client)} title="Voir la fiche client">
                <div>
                  <div className="row-title">{nomAffiche(f.client, clients)} · {f.montant}</div>
                  <div className="row-sub">
                    {f.intervention}
                    {f.pennylaneInvoiceId && <span className="pill pill-pennylane">Pennylane</span>}
                    {f.paiementCB && <span className="pill pill-muted" title={f.paiementCB.code ? "Transaction " + f.paiementCB.code : ""}>CB SumUp</span>}
                    {f.paiementCB && f.pennylanePaiement === "fait" && <span className="pill pill-ok">Payée dans Pennylane</span>}
                    {f.paiementCB && f.pennylanePaiement === "brouillon" && <span className="pill pill-todo" title="Pennylane ne peut marquer payée qu'une facture finalisée : ce sera fait dès qu'elle le sera.">Pennylane : en attente de finalisation</span>}
                    {f.paiementCB && f.pennylanePaiement === "erreur" && <span className="pill pill-alert" title={f.pennylanePaiementErreur}>Pennylane non mis à jour</span>}
                  </div>
                </div>
                <div className="row-actions">
                  <PastillePayee avecIcone onImpayer={onImpayer ? () => onImpayer(f.id) : null} />
                  <span className="row-delete-hover" onClick={(e) => e.stopPropagation()}><DeleteButton onConfirm={() => onDeleteFacturation(f.id)} label="" /></span>
                </div>
              </li>
            )}
          />
          <div className="total-ligne total-ligne-ok">
            <span>Total encaissé</span>
            <strong>{formatEuros(totalPayees)} HT</strong>
            {payeesSansMontant > 0 && (
              <span className="hint">
                ({payeesSansMontant} facture{payeesSansMontant > 1 ? "s" : ""} sans montant, non comptée{payeesSansMontant > 1 ? "s" : ""})
              </span>
            )}
          </div>
        </section>
      )}
      {onPayeCB && <RapprochementSumup facturation={facturation} reports={reports} settings={settings} clients={clients} onAssocier={onPayeCB} />}
      {onPayeCB && <RapprochementBancaireApercu facturation={facturation} clients={clients} />}
      {aEncaisser && (
        settings?.sumup?.mode === "solo" ? (
          <EncaisserCB
            item={aEncaisser}
            ttc={ttcFacturation(aEncaisser, reports, settings)}
            client={nomAffiche(aEncaisser.client, clients)}
            onFermer={() => setAEncaisser(null)}
            onPaye={(paiement) => onPayeCB(aEncaisser.id, paiement)}
          />
        ) : (
          <EncaisserTerminal
            item={aEncaisser}
            ttc={ttcFacturation(aEncaisser, reports, settings)}
            client={nomAffiche(aEncaisser.client, clients)}
            codesDejaRelies={facturation.map((f) => f.paiementCB?.code).filter(Boolean)}
            onFermer={() => setAEncaisser(null)}
            onPaye={(paiement) => onPayeCB(aEncaisser.id, paiement)}
          />
        )
      )}
    </div>
  );
}

/* ---------- Fluides frigorigènes ----------
   Bouteilles (neuves, de transfert, de récupération) et registre des charges
   et récupérations par client. Le contenu d'une bouteille se calcule :
   contenu de départ (pesée − tare, ou capacité pour une neuve) + fluide
   récupéré dedans − fluide chargé depuis. */

// PRG (pouvoir de réchauffement global) : tonnes équivalent CO2 = kg × PRG / 1000.
const FLUIDES = {
  R32: { prg: 675, couleur: "#5B8DEF" },
  R410A: { prg: 2088, couleur: "#E0679A" },
  R407C: { prg: 1774, couleur: "#9B7BE0" },
  R134a: { prg: 1430, couleur: "#4FB3A5" },
  R454B: { prg: 466, couleur: "#E8A33A" },
  R513A: { prg: 631, couleur: "#C9A227" },
  R449A: { prg: 1397, couleur: "#D46A4C" },
  R404A: { prg: 3922, couleur: "#B05BB5" },
  R1234yf: { prg: 4, couleur: "#6FB7D6" },
  R290: { prg: 3, couleur: "#7CB86A" },
  R744: { prg: 1, couleur: "#9AA5B1" },
  R22: { prg: 1810, couleur: "#8C8C8C" },
};
const couleurFluide = (fl) => FLUIDES[fl]?.couleur || "#8C8C8C";

const TYPES_BOUTEILLE = {
  neuve: { titre: "Neuves", seul: "Neuve", aide: "Fluide vierge, pour les charges.", pill: "pill-muted", vide: "Aucune bouteille neuve" },
  transfert: { titre: "Transfert", seul: "Transfert", aide: "Fluide récupéré en attente d'être réinjecté (même installation).", pill: "pill-pennylane", vide: "Aucune bouteille de transfert" },
  recuperation: { titre: "Récupération", seul: "Récupération", aide: "Fluide usagé à rendre au fournisseur pour retraitement.", pill: "pill-warm", vide: "Aucune bouteille de récupération" },
};

const nombreFr = (v) => {
  const n = parseFloat(String(v ?? "").replace(",", "."));
  return Number.isFinite(n) ? n : 0;
};
const kgFr = (n) => `${Number(n || 0).toLocaleString("fr-FR", { maximumFractionDigits: 2 })} kg`;
const dateFluide = (iso) => (iso ? new Date(iso + "T12:00:00").toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" }) : "");

function contenuBouteille(b, mouvements) {
  const lies = mouvements.filter((m) => m.bouteille === b.id);
  const tare = nombreFr(b.tare), brut = nombreFr(b.brut);
  const depart = tare && brut ? brut - tare : b.type === "neuve" ? nombreFr(b.capacite) : 0;
  const entre = lies.filter((m) => m.operation === "recuperation").reduce((s, m) => s + nombreFr(m.kg), 0);
  const sorti = lies.filter((m) => m.operation === "charge").reduce((s, m) => s + nombreFr(m.kg), 0);
  return Math.max(0, Math.round((depart + entre - sorti) * 1000) / 1000);
}

function PastilleFluide({ fluide }) {
  return <span className="fl-pastille" style={{ "--fl": couleurFluide(fluide) }}>{fluide || "?"}</span>;
}

// Fluide indiqué sur les machines d'une fiche client (unités extérieures).
function fluidesDuClient(fiche) {
  return (fiche?.machines || []).flatMap((m) => [...normalizeUnits(m.exterieur)].map((u) => ({ ...u, typeMachine: m.type }))).filter((u) => (u.fluide || "").trim());
}

function BouteilleForm({ initial, onCancel, onSubmit }) {
  const [b, setB] = useState(() => ({
    type: "neuve", numero: "", fluide: "R32", capacite: "", tare: "", brut: "",
    recue: toLocalISODate(new Date()), fournisseur: "", facture: "", photo: "", ...(initial || {}),
  }));
  const maj = (champ) => (e) => setB((x) => ({ ...x, [champ]: e.target.value }));
  const tare = nombreFr(b.tare), brut = nombreFr(b.brut);
  const valide = b.numero.trim() && b.fluide && nombreFr(b.capacite) > 0;
  return (
    <div className="fl-form-bouteille">
      <h4>{initial ? `Bouteille ${initial.numero}` : "Nouvelle bouteille"}</h4>
      <p className="hint">{TYPES_BOUTEILLE[b.type].aide}</p>
      <div className="fl-toggle">
        {Object.entries(TYPES_BOUTEILLE).map(([id, t]) => (
          <button key={id} type="button" className={"toggle-btn" + (b.type === id ? " active" : "")} onClick={() => setB({ ...b, type: id })}>{t.seul}</button>
        ))}
      </div>
      <div className="form-grid">
        <label>N° de bouteille<input value={b.numero} onChange={maj("numero")} placeholder="Gravé ou sur l'étiquette" /></label>
        <label>Fluide
          <select value={b.fluide} onChange={maj("fluide")}>{Object.keys(FLUIDES).map((x) => <option key={x}>{x}</option>)}</select>
        </label>
        <label>Capacité / charge nominale (kg)<input inputMode="decimal" value={b.capacite} onChange={maj("capacite")} placeholder="Ex : 9" /></label>
        <label>Tare — poids à vide (kg)<input inputMode="decimal" value={b.tare} onChange={maj("tare")} placeholder="Frappé « TW » sur le col" /></label>
        <label>Poids pesé à la réception (kg)<input inputMode="decimal" value={b.brut} onChange={maj("brut")} placeholder="Facultatif" /></label>
        <label>Date de réception<input type="date" value={b.recue} onChange={maj("recue")} /></label>
        <label>Fournisseur<input value={b.fournisseur} onChange={maj("fournisseur")} /></label>
        <label>N° de facture / bon de livraison<input value={b.facture} onChange={maj("facture")} placeholder="Facultatif" /></label>
        <div className="field-col grid-full">
          <SinglePhotoField label="Photo de l'étiquette (facultatif)" value={b.photo} onChange={(photo) => setB((x) => ({ ...x, photo }))} />
        </div>
      </div>
      {tare > 0 && brut > 0 && (
        <p className="hint">{b.type === "neuve"
          ? `Contenu de départ : ${kgFr(brut - tare)} de ${b.fluide} (pesée ${kgFr(brut)} − tare ${kgFr(tare)}).`
          : `Déjà ${kgFr(brut - tare)} dans la bouteille.`}</p>
      )}
      <div className="form-actions">
        <button type="button" className="btn-ghost" onClick={onCancel}>Annuler</button>
        <button type="button" className="btn-primary" disabled={!valide} onClick={() => onSubmit({ statut: "en_service", ...b, numero: b.numero.trim(), id: initial?.id || "bt" + Date.now() })}>
          {initial ? "Enregistrer" : "Ajouter la bouteille"}
        </button>
      </div>
    </div>
  );
}

function MouvementFluideForm({ clients, reports, bouteilles, mouvements, onCancel, onSubmit }) {
  const [f, setF] = useState({ date: toLocalISODate(new Date()), client: "", operation: "charge", fluide: "", rapport: "", notes: "" });
  // Une intervention peut utiliser plusieurs bouteilles : une ligne par bouteille.
  const nouvelleLigne = () => ({ id: "l" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), bouteille: "", kg: "", pesee: null });
  const [lignes, setLignes] = useState(() => [nouvelleLigne()]);
  const majLigne = (id, champs) => setLignes((l) => l.map((x) => (x.id === id ? { ...x, ...champs } : x)));
  const fiche = clients.find((c) => c.nom === f.client);
  const unites = fluidesDuClient(fiche);
  // Fluide proposé : celui de la machine du client, sinon le premier en stock.
  const fluide = f.fluide || unites[0]?.fluide?.trim() || bouteilles.find((b) => b.statut === "en_service")?.fluide || "R32";
  const possibles = bouteilles.filter((b) => b.statut === "en_service" && b.fluide === fluide &&
    (f.operation === "charge" ? ["neuve", "transfert"].includes(b.type) : ["transfert", "recuperation"].includes(b.type)));
  const quantiteDe = (l) => (l.pesee ? Math.abs(nombreFr(l.pesee.avant) - nombreFr(l.pesee.apres)) : nombreFr(l.kg));
  // Contenu d'une bouteille avant une ligne : on retire aussi les lignes
  // précédentes de ce formulaire sur la même bouteille.
  const avantLigne = (l, index) => {
    const b = possibles.find((x) => x.id === l.bouteille);
    if (!b) return 0;
    const precedentes = lignes.slice(0, index).filter((x) => x.bouteille === l.bouteille)
      .map((x) => ({ bouteille: x.bouteille, operation: f.operation, kg: quantiteDe(x) }));
    return contenuBouteille(b, [...mouvements, ...precedentes]);
  };
  const etats = lignes.map((l, i) => {
    const b = possibles.find((x) => x.id === l.bouteille);
    const q = quantiteDe(l);
    const avant = avantLigne(l, i);
    const apres = b ? (f.operation === "charge" ? avant - q : avant + q) : null;
    return { b, q, avant, apres, ok: !!b && q > 0 && (f.operation !== "charge" || apres >= -0.001) };
  });
  const total = etats.reduce((s, e) => s + e.q, 0);
  const rapportsClient = reports.filter((r) => r.client === f.client).slice(0, 12); // les plus récents d'abord
  const valide = f.client && etats.length > 0 && etats.every((e) => e.ok);
  const changerOperation = (op) => { setF({ ...f, operation: op }); setLignes((l) => l.map((x) => ({ ...x, bouteille: "" }))); };
  return (
    <section className="card form-card fl-form">
      <h3>Nouvelle opération</h3>
      <div className="fl-toggle">
        {[["charge", "Charge"], ["recuperation", "Récupération"]].map(([id, lib]) => (
          <button key={id} type="button" className={"toggle-btn" + (f.operation === id ? " active" : "")} onClick={() => changerOperation(id)}>{lib}</button>
        ))}
      </div>
      <div className="form-grid">
        <div className="field-col">Client
          <ClientSearchSelect clients={clients} value={f.client} onChange={(v) => setF({ ...f, client: v, rapport: "" })} placeholder="Nom du client" />
          {unites.length > 0 && <span className="hint">Machine du client : {unites.map((u) => `${u.fluide}${u.quantiteFluide ? ` (${u.quantiteFluide} kg)` : ""}`).join(", ")}</span>}
        </div>
        <label>Date<input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></label>
        <label>Fluide
          <select value={fluide} onChange={(e) => { setF({ ...f, fluide: e.target.value }); setLignes((l) => l.map((x) => ({ ...x, bouteille: "" }))); }}>
            {Object.keys(FLUIDES).map((x) => <option key={x}>{x}</option>)}
          </select>
        </label>
      </div>

      <div className="fl-lignes">
        {lignes.map((l, i) => {
          const e = etats[i];
          return (
            <div key={l.id} className="fl-rapport-ligne">
              <div className="fl-rapport-tete">
                <strong>{lignes.length > 1 ? `Bouteille ${i + 1}` : f.operation === "charge" ? "Bouteille utilisée" : "Bouteille de récupération"}</strong>
                {lignes.length > 1 && <button type="button" className="icon-btn" onClick={() => setLignes((x) => x.filter((y) => y.id !== l.id))} title="Retirer cette bouteille"><Icon name="trash" size={15} /></button>}
              </div>
              <select value={l.bouteille} onChange={(ev) => majLigne(l.id, { bouteille: ev.target.value })}>
                <option value="">{possibles.length ? "Choisir…" : `Aucune bouteille de ${fluide} disponible`}</option>
                {possibles.map((b) => <option key={b.id} value={b.id}>{b.numero} ({TYPES_BOUTEILLE[b.type].seul.toLowerCase()}) — {kgFr(avantLigne({ ...l, bouteille: b.id }, i))}</option>)}
              </select>
              <div className="fl-mode">
                <button type="button" className={"filter-btn" + (!l.pesee ? " active" : "")} onClick={() => majLigne(l.id, { pesee: null })}>Saisie</button>
                <button type="button" className={"filter-btn" + (l.pesee ? " active" : "")} onClick={() => majLigne(l.id, { pesee: { avant: "", apres: "" } })}>Par pesée</button>
              </div>
              {!l.pesee ? (
                <input inputMode="decimal" value={l.kg} onChange={(ev) => majLigne(l.id, { kg: ev.target.value })} placeholder="Quantité en kg, ex : 0,8" />
              ) : (
                <div className="fl-pesee">
                  <label>Bouteille avant (kg)<input inputMode="decimal" value={l.pesee.avant} onChange={(ev) => majLigne(l.id, { pesee: { ...l.pesee, avant: ev.target.value } })} /></label>
                  <label>Bouteille après (kg)<input inputMode="decimal" value={l.pesee.apres} onChange={(ev) => majLigne(l.id, { pesee: { ...l.pesee, apres: ev.target.value } })} /></label>
                  {e.q > 0 && <span className="hint">= {kgFr(e.q)} {f.operation === "charge" ? "chargés" : "récupérés"}</span>}
                </div>
              )}
              {e.b && e.q > 0 && (
                <span className={"hint" + (e.apres < 0 || (e.b.type !== "neuve" && e.apres > nombreFr(e.b.capacite) * 0.8) ? " alerte" : "")}>
                  {f.operation === "charge"
                    ? e.apres < 0 ? `Pas assez dans cette bouteille (il reste ${kgFr(e.avant)}) : ajoute une autre bouteille pour le reste.` : `Il restera ${kgFr(e.apres)} dans la bouteille ${e.b.numero}.`
                    : `La bouteille contiendra ${kgFr(e.apres)} sur ${kgFr(e.b.capacite)}${e.apres > nombreFr(e.b.capacite) * 0.8 ? " — au-delà de 80 %, prévois-en une autre." : "."}`}
                </span>
              )}
            </div>
          );
        })}
        <div className="fl-rapport-ajout">
          <button type="button" className="btn-ghost small" onClick={() => setLignes((l) => [...l, nouvelleLigne()])}><Icon name="plus" size={14} /> Une autre bouteille</button>
          {lignes.length > 1 && total > 0 && <span className="hint">Total : {kgFr(total)} {f.operation === "charge" ? "chargés" : "récupérés"}</span>}
        </div>
      </div>

      <div className="form-grid">
        <label className="grid-full">Rapport d'intervention lié (facultatif)
          <select value={f.rapport} onChange={(e) => setF({ ...f, rapport: e.target.value })} disabled={!f.client}>
            <option value="">Aucun</option>
            {rapportsClient.map((r) => <option key={r.id} value={r.id}>{labelType(r.type)} du {r.date}</option>)}
          </select>
        </label>
        <label className="grid-full">Remarque<input value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} placeholder="Ex : fuite sur raccord, contrôle d'étanchéité…" /></label>
      </div>
      <div className="form-actions">
        <button type="button" className="btn-ghost" onClick={onCancel}>Annuler</button>
        <button
          type="button"
          className="btn-primary"
          disabled={!valide}
          onClick={() => {
            const groupe = "g" + Date.now().toString(36);
            onSubmit(lignes.map((l, i) => ({
              id: "fm" + Date.now() + "-" + i, date: f.date, client: f.client, operation: f.operation, fluide, bouteille: l.bouteille,
              kg: Math.round(etats[i].q * 1000) / 1000, rapport: f.rapport || "", notes: f.notes.trim(),
              ...(lignes.length > 1 ? { groupe } : {}),
              ...(l.pesee ? { poidsAvant: nombreFr(l.pesee.avant), poidsApres: nombreFr(l.pesee.apres) } : {}),
            })));
          }}
        >
          Enregistrer
        </button>
      </div>
    </section>
  );
}

// Carte d'une bouteille : ce qu'il reste, en gros ; le poids à lire sur la
// balance ; et l'historique des interventions faites avec elle.
function CarteBouteille({ b, mouvements, reports, clients, onModifier, onHorsService }) {
  const [ouvert, setOuvert] = useState(false);
  const type = b.type;
  const reste = contenuBouteille(b, mouvements);
  const cap = nombreFr(b.capacite) || 0;
  const pct = cap ? Math.min(100, Math.round((reste / cap) * 100)) : 0;
  const tare = nombreFr(b.tare), brut = nombreFr(b.brut);
  const depart = tare && brut ? brut - tare : type === "neuve" ? cap : 0;
  // Ordre chronologique (à date égale, ordre de saisie).
  const lies = mouvements.filter((m) => m.bouteille === b.id).sort((x, y) => String(x.date).localeCompare(String(y.date)) || String(x.id).localeCompare(String(y.id), undefined, { numeric: true }));
  const totalOp = (op) => lies.filter((m) => m.operation === op).reduce((s, m) => s + nombreFr(m.kg), 0);
  const plein = type !== "neuve" && cap && reste > cap * 0.8;
  const vide = type === "neuve" && reste <= 0.05;
  const couleur = couleurFluide(b.fluide);
  return (
    <li className="fl-carte-bouteille" style={{ "--fl": couleur }}>
      <div className="fl-cb-tete">
        <div>
          <div className="fl-cb-numero">{b.numero}</div>
          <div className="fl-cb-origine">{[b.fournisseur, b.recue ? `${type === "transfert" ? "depuis le" : "reçue le"} ${dateFluide(b.recue)}` : ""].filter(Boolean).join(" · ")}</div>
        </div>
        <div className="fl-cb-reste">
          <strong>{kgFr(reste)}</strong>
          <span>{type === "neuve" ? "restants" : "dedans"}</span>
        </div>
      </div>
      <div className="fl-cb-jauge">
        <div className="fl-jauge"><span style={{ width: pct + "%", background: couleur }} /></div>
        <span>{pct} %{cap ? ` de ${kgFr(cap)}` : ""}</span>
      </div>
      {(plein || vide) && <div className="fl-cb-alerte">{vide ? "Bouteille vide" : "Remplie à plus de 80 % : prévois-en une autre"}</div>}
      <div className="fl-cb-chiffres">
        {type === "neuve" ? (
          <div><span>Utilisé</span><strong>{kgFr(Math.max(0, depart - reste))}</strong></div>
        ) : (
          <div><span>Récupéré</span><strong>{kgFr(totalOp("recuperation"))}</strong></div>
        )}
        {tare > 0 ? (
          <div><span>Sur la balance</span><strong>{kgFr(tare + reste)}</strong><em>tare {kgFr(tare)}</em></div>
        ) : (
          <div><span>Capacité</span><strong>{kgFr(cap)}</strong></div>
        )}
      </div>
      <div className="fl-actions-bouteille">
        <button type="button" className={"btn-ghost small" + (ouvert ? " active" : "")} onClick={() => setOuvert(!ouvert)}>
          <Icon name={ouvert ? "chevronDown" : "chevronRight"} size={13} /> Historique ({lies.length})
        </button>
        <button type="button" className="btn-ghost small" onClick={onModifier}><Icon name="edit" size={13} /> Modifier</button>
        <button type="button" className="btn-ghost small" onClick={onHorsService}>{type === "neuve" ? "Vide" : type === "recuperation" ? "Rendue" : "Vidée"}</button>
      </div>
      {ouvert && (
        <div className="fl-cb-historique">
          <div className="fl-cb-ligne depart">
            <span>{dateFluide(b.recue) || "Départ"}</span>
            <span>{type === "neuve" ? "Contenu de départ" : "Mise en service"}</span>
            <strong>{kgFr(depart)}</strong>
          </div>
          {lies.map((m) => {
            const r = m.rapport ? reports.find((x) => x.id === m.rapport) : null;
            return (
              <div key={m.id} className="fl-cb-ligne">
                <span>{dateFluide(m.date)}</span>
                <span>
                  {m.operation === "charge" ? "Charge" : "Récupération"} · {nomAffiche(m.client, clients)}
                  {(r || m.notes) && <em>{[r ? `${labelType(r.type)} du ${r.date}` : "", m.notes].filter(Boolean).join(" — ")}</em>}
                </span>
                <strong className={m.operation}>{m.operation === "charge" ? "−" : "+"} {kgFr(m.kg)}</strong>
              </div>
            );
          })}
          {lies.length === 0 && <p className="empty">Aucune intervention avec cette bouteille pour l'instant.</p>}
          <div className="fl-cb-ligne total">
            <span />
            <span>Il reste</span>
            <strong>{kgFr(reste)}</strong>
          </div>
        </div>
      )}
    </li>
  );
}

function LigneMouvement({ m, bouteilles, reports, avecClient, clients, onDelete }) {
  const rapport = m.rapport ? reports.find((r) => r.id === m.rapport) : null;
  return (
    <li className="row fl-mouvement">
      <span className={"fl-op " + m.operation}>{m.operation === "charge" ? "+" : "−"}</span>
      <div className="grow">
        <div className="row-title">{avecClient ? `${nomAffiche(m.client, clients)} · ` : `${m.operation === "charge" ? "Charge" : "Récupération"} · `}{kgFr(m.kg)} <PastilleFluide fluide={m.fluide} /></div>
        <div className="row-sub">
          {avecClient ? `${m.operation === "charge" ? "Charge" : "Récupération"} · ` : ""}{dateFluide(m.date)} · bouteille {bouteilles.find((b) => b.id === m.bouteille)?.numero || "?"}
        </div>
        {(rapport || m.notes) && <div className="row-sub">{[rapport ? `${labelType(rapport.type)} du ${rapport.date}` : "", m.notes].filter(Boolean).join(" — ")}</div>}
      </div>
      <span className="row-delete-hover" onClick={(e) => e.stopPropagation()}><DeleteButton onConfirm={() => onDelete(m.id)} label="" /></span>
    </li>
  );
}

function FluidesFrigorigenes({ clients, reports, bouteilles, mouvements, erreur, onSaveBouteille, onDeleteBouteille, onSaveMouvement, onDeleteMouvement }) {
  const [vue, setVue] = useState("stock");
  const [formOp, setFormOp] = useState(false);
  const [formBouteille, setFormBouteille] = useState(null); // null | "nouvelle" | bouteille
  const [fluideVu, setFluideVu] = useState("");
  const [clientVu, setClientVu] = useState("");
  const [annee, setAnnee] = useState(String(new Date().getFullYear()));
  const [voirHorsService, setVoirHorsService] = useState(false);

  const actives = bouteilles.filter((b) => b.statut !== "vide" && b.statut !== "rendue");
  const horsService = bouteilles.filter((b) => b.statut === "vide" || b.statut === "rendue");
  const fluidesPresents = Object.keys(FLUIDES).filter((fl) => actives.some((b) => b.fluide === fl));
  const fluideActif = fluidesPresents.includes(fluideVu) ? fluideVu : fluidesPresents[0] || "";
  const tries = [...mouvements].sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.id).localeCompare(String(a.id)));

  const enregistrerBouteille = (b) => { onSaveBouteille(b); setFormBouteille(null); setFluideVu(b.fluide); };

  const parMois = (liste) => {
    const groupes = [];
    liste.forEach((m) => {
      const cle = String(m.date).slice(0, 7);
      let g = groupes.find((x) => x.cle === cle);
      if (!g) {
        const brut = new Date(cle + "-15T12:00:00").toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
        g = { cle, label: brut.charAt(0).toUpperCase() + brut.slice(1), items: [] };
        groupes.push(g);
      }
      g.items.push(m);
    });
    return groupes;
  };

  const annees = [...new Set([String(new Date().getFullYear()), ...mouvements.map((m) => String(m.date).slice(0, 4)), ...bouteilles.map((b) => String(b.recue || "").slice(0, 4))].filter((a) => /^\d{4}$/.test(a)))].sort().reverse();
  const bilan = Object.keys(FLUIDES).map((fl) => {
    const ms = mouvements.filter((m) => m.fluide === fl && String(m.date).startsWith(annee));
    const achete = bouteilles.filter((b) => b.fluide === fl && b.type === "neuve" && String(b.recue || "").startsWith(annee))
      .reduce((s, b) => s + (nombreFr(b.brut) && nombreFr(b.tare) ? nombreFr(b.brut) - nombreFr(b.tare) : nombreFr(b.capacite)), 0);
    const charge = ms.filter((m) => m.operation === "charge").reduce((s, m) => s + nombreFr(m.kg), 0);
    const recup = ms.filter((m) => m.operation === "recuperation").reduce((s, m) => s + nombreFr(m.kg), 0);
    const stock = actives.filter((b) => b.fluide === fl && b.type === "neuve").reduce((s, b) => s + contenuBouteille(b, mouvements), 0);
    const aRendre = actives.filter((b) => b.fluide === fl && b.type === "recuperation").reduce((s, b) => s + contenuBouteille(b, mouvements), 0);
    return { fl, achete, charge, recup, stock, aRendre, teq: (charge * FLUIDES[fl].prg) / 1000 };
  }).filter((x) => x.achete || x.charge || x.recup || x.stock || x.aRendre);

  // Registre de l'année en CSV (s'ouvre dans Excel / Numbers).
  const exporterCsv = () => {
    const cellule = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lignes = [["Date", "Client", "Opération", "Fluide", "Quantité (kg)", "t éq. CO2", "Bouteille", "Type de bouteille", "Rapport", "Remarque"]];
    tries.filter((m) => String(m.date).startsWith(annee)).reverse().forEach((m) => {
      const b = bouteilles.find((x) => x.id === m.bouteille);
      const r = m.rapport ? reports.find((x) => x.id === m.rapport) : null;
      lignes.push([m.date.split("-").reverse().join("/"), nomAffiche(m.client, clients), m.operation === "charge" ? "Charge" : "Récupération", m.fluide,
        String(m.kg).replace(".", ","), ((nombreFr(m.kg) * (FLUIDES[m.fluide]?.prg || 0)) / 1000).toFixed(3).replace(".", ","),
        b?.numero || "", b ? TYPES_BOUTEILLE[b.type]?.seul : "", r ? `${labelType(r.type)} du ${r.date}` : "", m.notes || ""]);
    });
    lignes.push([]);
    lignes.push(["Bilan " + annee, "Acheté (kg)", "Chargé (kg)", "Récupéré (kg)", "Stock neuf (kg)", "À rendre (kg)", "t éq. CO2 chargées"]);
    bilan.forEach((x) => lignes.push([x.fl, x.achete, x.charge, x.recup, x.stock, x.aRendre, x.teq.toFixed(3)].map((v) => String(v).replace(".", ","))));
    const texte = "﻿" + lignes.map((l) => l.map(cellule).join(";")).join("\r\n");
    const url = URL.createObjectURL(new Blob([texte], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url; a.download = `Registre fluides ${annee}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  };

  return (
    <div className="fluides">
      <header className="page-head row-between">
        <div>
          <h1>Fluides frigorigènes</h1>
          <p>Bouteilles, charges et récupérations par client — registre F-Gas</p>
        </div>
        <button className="btn-primary" onClick={() => setFormOp(!formOp)}><Icon name="plus" size={16} /> Charge / récupération</button>
      </header>

      {erreur && (
        <div className="card">
          <p className="hint alerte"><Icon name="alert" size={13} /> L'onglet n'est pas encore prêt : le script SQL « fluides.sql » doit être lancé dans Supabase.</p>
        </div>
      )}

      {formOp && (
        <MouvementFluideForm
          clients={clients}
          reports={reports}
          bouteilles={bouteilles}
          mouvements={mouvements}
          onCancel={() => setFormOp(false)}
          onSubmit={(liste) => { const ms = Array.isArray(liste) ? liste : [liste]; ms.forEach((m) => onSaveMouvement(m)); setFormOp(false); if (ms[0]) setFluideVu(ms[0].fluide); }}
        />
      )}

      <div className="filters fl-onglets">
        {[["stock", "Bouteilles"], ["mouvements", "Charges / récup."], ["client", "Par client"], ["bilan", "Bilan annuel"]].map(([id, lib]) => (
          <button key={id} className={"filter-btn" + (vue === id ? " active" : "")} onClick={() => setVue(id)}>{lib}</button>
        ))}
      </div>

      {vue === "stock" && (
        <>
          <div className="fl-barre-fluide">
            {fluidesPresents.length > 0 ? (
              <label className="fl-select" style={{ "--fl": couleurFluide(fluideActif) }}>
                <span>Fluide</span>
                <select value={fluideActif} onChange={(e) => setFluideVu(e.target.value)}>
                  {fluidesPresents.map((fl) => {
                    const n = actives.filter((b) => b.fluide === fl).length;
                    return <option key={fl} value={fl}>{fl} — {n} bouteille{n > 1 ? "s" : ""}</option>;
                  })}
                </select>
              </label>
            ) : <p className="empty grow">Aucune bouteille pour l'instant : ajoute ta première bouteille.</p>}
            <button type="button" className="btn-ghost fl-ajout" onClick={() => setFormBouteille(formBouteille ? null : "nouvelle")}><Icon name="plus" size={16} /> Bouteille</button>
          </div>

          {formBouteille && (
            <section className="card">
              <BouteilleForm
                key={formBouteille === "nouvelle" ? "nouvelle" : formBouteille.id}
                initial={formBouteille === "nouvelle" ? null : formBouteille}
                onCancel={() => setFormBouteille(null)}
                onSubmit={enregistrerBouteille}
              />
            </section>
          )}

          {fluideActif && (() => {
            const duFluide = actives.filter((b) => b.fluide === fluideActif);
            const total = (type) => duFluide.filter((b) => b.type === type).reduce((s, b) => s + contenuBouteille(b, mouvements), 0);
            return (
              <>
                <div className="fl-trio" style={{ "--fl": couleurFluide(fluideActif) }}>
                  <div><span>Neuf disponible</span><strong>{kgFr(total("neuve"))}</strong></div>
                  <div><span>En transfert</span><strong>{kgFr(total("transfert"))}</strong></div>
                  <div><span>Récupéré à rendre</span><strong>{kgFr(total("recuperation"))}</strong></div>
                </div>
                {Object.entries(TYPES_BOUTEILLE).map(([type, T]) => {
                  const liste = duFluide.filter((b) => b.type === type);
                  return (
                    <section key={type} className="card fl-groupe">
                      <div className="fl-groupe-tete">
                        <h3>{T.titre} <span className={"pill " + T.pill}>{liste.length}</span></h3>
                        <span className="hint">{T.aide}</span>
                      </div>
                      {liste.length === 0 ? <p className="empty">{T.vide} en {fluideActif}.</p> : (
                        <ul className="fl-cartes">
                          {liste.map((b) => (
                            <CarteBouteille
                              key={b.id}
                              b={b}
                              mouvements={mouvements}
                              reports={reports}
                              clients={clients}
                              onModifier={() => setFormBouteille(b)}
                              onHorsService={() => onSaveBouteille({ ...b, statut: type === "neuve" ? "vide" : "rendue", horsServiceLe: toLocalISODate(new Date()) })}
                            />
                          ))}
                        </ul>
                      )}
                    </section>
                  );
                })}
              </>
            );
          })()}

          {horsService.length > 0 && (
            <section className="card">
              <button type="button" className="fl-replier" onClick={() => setVoirHorsService(!voirHorsService)}>
                <Icon name={voirHorsService ? "chevronDown" : "chevronRight"} size={16} /> Bouteilles vides ou rendues ({horsService.length})
              </button>
              {voirHorsService && (
                <ul className="list">
                  {horsService.map((b) => (
                    <li key={b.id} className="row">
                      <PastilleFluide fluide={b.fluide} />
                      <div className="grow">
                        <div className="row-title">{b.numero} <span className="pill pill-muted">{b.statut === "rendue" ? "Rendue" : "Vide"}</span></div>
                        <div className="row-sub">{TYPES_BOUTEILLE[b.type]?.seul} · {b.fournisseur}{b.horsServiceLe ? ` · depuis le ${dateFluide(b.horsServiceLe)}` : ""}</div>
                      </div>
                      <button type="button" className="btn-ghost small" onClick={() => onSaveBouteille({ ...b, statut: "en_service", horsServiceLe: "" })}>Remettre en service</button>
                      <span className="row-delete-hover"><DeleteButton onConfirm={() => onDeleteBouteille(b.id)} label="" /></span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </>
      )}

      {vue === "mouvements" && (
        <section className="card">
          {tries.length === 0 && <p className="empty">Aucune charge ni récupération enregistrée.</p>}
          {parMois(tries).map((g) => (
            <div key={g.cle} className="month-group">
              <h4 className="month-heading">{g.label}</h4>
              <ul className="list">
                {g.items.map((m) => <LigneMouvement key={m.id} m={m} bouteilles={bouteilles} reports={reports} clients={clients} avecClient onDelete={onDeleteMouvement} />)}
              </ul>
            </div>
          ))}
        </section>
      )}

      {vue === "client" && (() => {
        const fiche = clients.find((c) => c.nom === clientVu);
        const ms = tries.filter((m) => m.client === clientVu);
        const unites = fluidesDuClient(fiche);
        return (
          <>
            <section className="card">
              <ClientSearchSelect clients={clients} value={clientVu} onChange={setClientVu} placeholder="Choisir un client" />
            </section>
            {clientVu && (
              <section className="card">
                <h3>{nomAffiche(clientVu, clients)}</h3>
                {unites.length === 0 && <p className="hint">Aucun fluide renseigné sur le matériel de la fiche.</p>}
                {unites.map((u, i) => (
                  <div key={i} className="fl-machine">
                    <PastilleFluide fluide={u.fluide.trim()} />
                    <span>
                      <strong>{u.typeMachine || "Machine"}</strong>{u.marque ? ` · ${u.marque}` : ""}
                      {u.quantiteFluide ? ` · charge d'origine ${kgFr(nombreFr(u.quantiteFluide))} · ${((nombreFr(u.quantiteFluide) * (FLUIDES[u.fluide.trim()]?.prg || 0)) / 1000).toLocaleString("fr-FR", { maximumFractionDigits: 2 })} t éq. CO2` : ""}
                    </span>
                  </div>
                ))}
                <div className="fl-totaux">
                  <div><span>Chargé</span><strong>{kgFr(ms.filter((m) => m.operation === "charge").reduce((s, m) => s + nombreFr(m.kg), 0))}</strong></div>
                  <div><span>Récupéré</span><strong>{kgFr(ms.filter((m) => m.operation === "recuperation").reduce((s, m) => s + nombreFr(m.kg), 0))}</strong></div>
                </div>
                {ms.length === 0 ? <p className="empty">Aucune opération pour ce client.</p> : (
                  <ul className="list">
                    {ms.map((m) => <LigneMouvement key={m.id} m={m} bouteilles={bouteilles} reports={reports} clients={clients} onDelete={onDeleteMouvement} />)}
                  </ul>
                )}
              </section>
            )}
          </>
        );
      })()}

      {vue === "bilan" && (
        <section className="card">
          <div className="row-between fl-bilan-tete">
            <label className="fl-annee">Année
              <select value={annee} onChange={(e) => setAnnee(e.target.value)}>{annees.map((a) => <option key={a}>{a}</option>)}</select>
            </label>
            <button className="btn-ghost small" onClick={exporterCsv} disabled={bilan.length === 0}><Icon name="download" size={14} /> Exporter (Excel)</button>
          </div>
          <p className="hint">Les chiffres utiles pour la déclaration annuelle des fluides (registre F-Gas).</p>
          {bilan.length === 0 && <p className="empty">Rien d'enregistré pour {annee}.</p>}
          <div className="fl-bilan">
            {bilan.map((x) => (
              <div key={x.fl} className="fl-bilan-ligne">
                <PastilleFluide fluide={x.fl} />
                <div className="fl-bilan-grille">
                  <div><span>Acheté</span><strong>{kgFr(x.achete)}</strong></div>
                  <div><span>Chargé</span><strong>{kgFr(x.charge)}</strong></div>
                  <div><span>Récupéré</span><strong>{kgFr(x.recup)}</strong></div>
                  <div><span>En stock</span><strong>{kgFr(x.stock)}</strong></div>
                </div>
                <div className="fl-bilan-teq">{x.teq.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} t éq. CO2 chargées{x.aRendre ? ` · ${kgFr(x.aRendre)} récupérés à rendre` : ""}</div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

// Fluide frigorigène chargé ou récupéré pendant l'intervention (rapport).
// Chaque ligne devient une opération de l'onglet Fluides à l'enregistrement.
function FluidesDuRapport({ value, onChange, bouteilles, mouvements, rapportId, fluideDefaut }) {
  const [pesees, setPesees] = useState({});
  // Contenu des bouteilles sans compter ce rapport (il est recalculé ici).
  const autres = mouvements.filter((m) => !rapportId || m.rapport !== rapportId);
  const ajouter = (operation) => onChange([...value, { id: "f" + Date.now().toString(36), operation, fluide: fluideDefaut || "R32", bouteille: "", bouteilleNumero: "", kg: "" }]);
  const maj = (id, champs) => onChange(value.map((o) => (o.id === id ? { ...o, ...champs } : o)));
  const actives = bouteilles.filter((b) => b.statut !== "vide" && b.statut !== "rendue");
  return (
    <div className="block mt fl-rapport">
      <label>Fluide frigorigène</label>
      {value.length === 0 && <p className="hint">Aucune charge ni récupération sur cette intervention.</p>}
      {value.map((o) => {
        const possibles = actives.filter((b) => b.fluide === o.fluide &&
          (o.operation === "charge" ? ["neuve", "transfert"].includes(b.type) : ["transfert", "recuperation"].includes(b.type)));
        const p = pesees[o.id];
        const quantite = p ? Math.abs(nombreFr(p.avant) - nombreFr(p.apres)) : nombreFr(o.kg);
        const b = bouteilles.find((x) => x.id === o.bouteille);
        // Les autres lignes de ce rapport sur la même bouteille comptent aussi.
        const memeBouteille = value.filter((x) => x.id !== o.id && x.bouteille === o.bouteille);
        const avant = b ? contenuBouteille(b, [...autres, ...memeBouteille.map((x) => ({ ...x, kg: nombreFr(x.kg) }))]) : 0;
        const apres = b ? (o.operation === "charge" ? avant - quantite : avant + quantite) : null;
        return (
          <div key={o.id} className="fl-rapport-ligne">
            <div className="fl-rapport-tete">
              <div className="fl-toggle">
                {[["charge", "Charge"], ["recuperation", "Récupération"]].map(([id, lib]) => (
                  <button key={id} type="button" className={"toggle-btn" + (o.operation === id ? " active" : "")} onClick={() => maj(o.id, { operation: id, bouteille: "", bouteilleNumero: "" })}>{lib}</button>
                ))}
              </div>
              <button type="button" className="icon-btn" onClick={() => onChange(value.filter((x) => x.id !== o.id))} title="Retirer"><Icon name="trash" size={15} /></button>
            </div>
            <div className="form-grid">
              <label>Fluide
                <select value={o.fluide} onChange={(e) => maj(o.id, { fluide: e.target.value, bouteille: "", bouteilleNumero: "" })}>
                  {Object.keys(FLUIDES).map((x) => <option key={x}>{x}</option>)}
                </select>
              </label>
              <div className="field-col">Quantité
                <div className="fl-mode">
                  <button type="button" className={"filter-btn" + (!p ? " active" : "")} onClick={() => setPesees((x) => { const n = { ...x }; delete n[o.id]; return n; })}>Saisie</button>
                  <button type="button" className={"filter-btn" + (p ? " active" : "")} onClick={() => setPesees((x) => ({ ...x, [o.id]: { avant: "", apres: "" } }))}>Par pesée</button>
                </div>
                {!p ? (
                  <input inputMode="decimal" value={o.kg} onChange={(e) => maj(o.id, { kg: e.target.value })} placeholder="En kg, ex : 0,8" />
                ) : (
                  <div className="fl-pesee">
                    <label>Bouteille avant (kg)<input inputMode="decimal" value={p.avant} onChange={(e) => { const n = { ...p, avant: e.target.value }; setPesees((x) => ({ ...x, [o.id]: n })); maj(o.id, { kg: String(Math.abs(nombreFr(n.avant) - nombreFr(n.apres))), poidsAvant: nombreFr(n.avant), poidsApres: nombreFr(n.apres) }); }} /></label>
                    <label>Bouteille après (kg)<input inputMode="decimal" value={p.apres} onChange={(e) => { const n = { ...p, apres: e.target.value }; setPesees((x) => ({ ...x, [o.id]: n })); maj(o.id, { kg: String(Math.abs(nombreFr(n.avant) - nombreFr(n.apres))), poidsAvant: nombreFr(n.avant), poidsApres: nombreFr(n.apres) }); }} /></label>
                    {quantite > 0 && <span className="hint">= {kgFr(quantite)} {o.operation === "charge" ? "chargés" : "récupérés"}</span>}
                  </div>
                )}
              </div>
              <label className="grid-full">{o.operation === "charge" ? "Bouteille utilisée" : "Bouteille de récupération"}
                <select value={o.bouteille} onChange={(e) => { const x = bouteilles.find((y) => y.id === e.target.value); maj(o.id, { bouteille: e.target.value, bouteilleNumero: x?.numero || "" }); }}>
                  <option value="">{possibles.length ? "Choisir…" : `Aucune bouteille de ${o.fluide} (ajoute-la dans l'onglet Fluides)`}</option>
                  {possibles.map((x) => <option key={x.id} value={x.id}>{x.numero} ({TYPES_BOUTEILLE[x.type].seul.toLowerCase()}) — {kgFr(contenuBouteille(x, autres))}</option>)}
                </select>
                {b && quantite > 0 && (
                  <span className={"hint" + (apres < 0 ? " alerte" : "")}>
                    {o.operation === "charge"
                      ? apres < 0 ? `Pas assez dans cette bouteille (il reste ${kgFr(avant)}).` : `Il restera ${kgFr(apres)} dans la bouteille ${b.numero}.`
                      : `La bouteille contiendra ${kgFr(apres)} sur ${kgFr(b.capacite)}.`}
                  </span>
                )}
              </label>
            </div>
          </div>
        );
      })}
      <div className="fl-rapport-ajout">
        <button type="button" className="btn-ghost small" onClick={() => ajouter("charge")}><Icon name="plus" size={14} /> Charge</button>
        <button type="button" className="btn-ghost small" onClick={() => ajouter("recuperation")}><Icon name="plus" size={14} /> Récupération</button>
      </div>
    </div>
  );
}

// Date « JJ/MM/AAAA » d'un rapport → « AAAA-MM-JJ ».
function dateRapportVersIso(d) {
  const m = String(d || "").match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  return m ? `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}` : toLocalISODate(new Date());
}

// Lignes de fluide valides d'un rapport (quantité et bouteille renseignées).
function fluidesValides(r) {
  return (Array.isArray(r?.fluides) ? r.fluides : []).filter((o) => o && o.bouteille && nombreFr(o.kg) > 0);
}

/* ---------- Génération du document HTML pour l'aperçu PDF (nouvel onglet) ---------- */
// Calcule le statut de l'entretien contractuel annuel d'un client :
// - doneThisYear : un entretien a déjà été fait depuis l'échéance de l'an dernier
// - dueDate : échéance de CETTE année (même si elle est déjà passée — dans ce
//   cas, le statut reste "à faire" tant que l'entretien n'est pas réalisé,
//   il ne se réinitialise jamais tout seul en l'absence d'action)
// - isUrgent : on est à moins d'un mois de l'échéance (ou après, en retard) et ce n'est pas encore fait
function getEntretienStatus(client, reports) {
  if (!aUnContrat(client)) return null;
  const today = new Date();
  const mois = parseInt(client.moisEcheance, 10);
  const anneeEnCours = today.getFullYear();

  if (!mois || mois < 1 || mois > 12) {
    // Pas de mois d'échéance défini (ex : contrat tout juste ajouté, avant
    // d'avoir choisi le mois) : on ne signale jamais "à faire" dans ce cas,
    // pour éviter une fausse alerte immédiate — on invite juste à le renseigner.
    const rapportAnnee = reports.find((r) => {
      if (r.type !== "entretien" || r.client !== client.nom) return false;
      const parts = (r.date || "").split("/");
      return parts.length === 3 && parseInt(parts[2], 10) === anneeEnCours;
    });
    return { doneThisYear: !!rapportAnnee, rapportAnnee, dueDate: null, isUrgent: false, moisNonDefini: true, annee: anneeEnCours };
  }

  // Un client est considéré "nouveau" s'il n'a jamais eu le moindre rapport
  // d'entretien enregistré dans l'app — dans ce cas, on évite de viser une
  // échéance déjà dans le mois qui vient (ou déjà passée), pour ne pas
  // déclencher une alerte immédiate juste après la signature du contrat : on
  // la reporte alors à l'année suivante. Pour un client déjà suivi, l'échéance
  // reste toujours celle de l'année en cours, y compris si elle est dépassée
  // (le statut reste "à faire" tant que l'entretien n'est pas réalisé, il ne
  // se réinitialise jamais tout seul).
  const aDejaUnHistorique = reports.some((r) => r.type === "entretien" && r.client === client.nom);

  let anneeEcheance = anneeEnCours;
  if (!aDejaUnHistorique) {
    const dueDateTest = new Date(anneeEnCours, mois - 1, 1);
    const unMoisAvantTest = new Date(dueDateTest);
    unMoisAvantTest.setMonth(unMoisAvantTest.getMonth() - 1);
    if (today >= unMoisAvantTest) {
      anneeEcheance = anneeEnCours + 1;
    }
  }

  const dueDate = new Date(anneeEcheance, mois - 1, 1);

  const rapportAnnee = reports.find((r) => {
    if (r.type !== "entretien" || r.client !== client.nom) return false;
    const parts = (r.date || "").split("/");
    return parts.length === 3 && parseInt(parts[2], 10) === anneeEcheance;
  });
  const doneThisYear = !!rapportAnnee;

  const unMoisAvant = new Date(dueDate);
  unMoisAvant.setMonth(unMoisAvant.getMonth() - 1);
  const isUrgent = !doneThisYear && today >= unMoisAvant;
  const isOverdue = !doneThisYear && today > dueDate;

  return { doneThisYear, rapportAnnee, dueDate, isUrgent, isOverdue, annee: anneeEcheance };
}

// Formate une date en "YYYY-MM-DD" à partir de ses composants LOCAUX (jour,
// mois, année) — contrairement à toISOString() qui convertit en UTC et peut
// décaler la date d'un jour selon le fuseau horaire de l'utilisateur.
// Convertit une adresse en coordonnées (latitude/longitude) via l'API Adresse
// du gouvernement français (gratuite, sans clé, données officielles BAN).
// Retourne null si l'adresse est vide ou n'a pas pu être localisée.
async function geocodeAddress(adresse) {
  if (!adresse || !adresse.trim()) return null;
  try {
    const res = await fetch(`https://api-adresse.data.gouv.fr/search/?q=${encodeURIComponent(adresse)}&limit=1`);
    if (!res.ok) return null;
    const data = await res.json();
    const feature = data?.features?.[0];
    if (!feature) return null;
    const [lng, lat] = feature.geometry.coordinates;
    return { lat, lng };
  } catch (_e) {
    return null;
  }
}

/* ---------- Carte interactive des secteurs clients (Leaflet, chargé via CDN) ---------- */
function ClientsMap({ clients, onUpdateClient, onOpenClient, entrepriseNom, entrepriseAdresse }) {
  const mapRef = useRef(null);
  const mapInstance = useRef(null);
  const markersLayer = useRef(null);
  const [geocoding, setGeocoding] = useState(false);
  const geocodedOnce = useRef(false);
  const [companyCoords, setCompanyCoords] = useState(null);
  const companyGeocodedOnce = useRef(false);

  // Géocode une seule fois votre propre adresse d'entreprise, pour l'afficher
  // en repère rouge distinct sur la carte (repère visuel de distance).
  useEffect(() => {
    if (companyGeocodedOnce.current || !entrepriseAdresse || !entrepriseAdresse.trim()) return;
    companyGeocodedOnce.current = true;
    geocodeAddress(entrepriseAdresse).then((coords) => { if (coords) setCompanyCoords(coords); });
  }, [entrepriseAdresse]);

  // Géocode une fois (au premier affichage de la carte) tous les clients qui
  // ont une adresse mais pas encore de coordonnées enregistrées — puis les
  // sauvegarde sur la fiche client pour ne plus refaire cet appel ensuite.
  useEffect(() => {
    if (geocodedOnce.current) return;
    geocodedOnce.current = true;
    const aGeocoder = clients.filter((c) => c.adresse && c.adresse.trim() && (c.lat === undefined || c.lat === null));
    if (aGeocoder.length === 0) return;

    (async () => {
      setGeocoding(true);
      for (const c of aGeocoder) {
        const coords = await geocodeAddress(c.adresse);
        onUpdateClient({ ...c, lat: coords ? coords.lat : null, lng: coords ? coords.lng : null });
        // Petite pause pour rester respectueux de l'API publique et gratuite.
        await new Promise((r) => setTimeout(r, 200));
      }
      setGeocoding(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Initialise la carte une seule fois.
  useEffect(() => {
    if (!mapRef.current || mapInstance.current || !window.L) return;
    mapInstance.current = window.L.map(mapRef.current).setView([46.6, 2.4], 6); // Centre France
    window.L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
      maxZoom: 19,
    }).addTo(mapInstance.current);
    markersLayer.current = window.L.layerGroup().addTo(mapInstance.current);
  }, []);

  // Met à jour les marqueurs à chaque changement de la liste des clients géocodés.
  useEffect(() => {
    if (!mapInstance.current || !markersLayer.current || !window.L) return;
    markersLayer.current.clearLayers();
    const points = [];

    if (companyCoords) {
      const monIcone = window.L.icon({
        iconUrl: "https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-red.png",
        shadowUrl: "https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-shadow.png",
        iconSize: [25, 41],
        iconAnchor: [12, 41],
        popupAnchor: [1, -34],
        shadowSize: [41, 41],
      });
      const monMarqueur = window.L.marker([companyCoords.lat, companyCoords.lng], { icon: monIcone, zIndexOffset: 1000 }).addTo(markersLayer.current);
      monMarqueur.bindTooltip(`<div class="map-hover-card"><strong>${escapeHtml(entrepriseNom || "Mon entreprise")}</strong><br/>Votre adresse</div>`, { direction: "top", offset: [0, -40] });
      monMarqueur.bindPopup(`<strong>${escapeHtml(entrepriseNom || "Mon entreprise")}</strong><br/>Votre adresse`);
      points.push([companyCoords.lat, companyCoords.lng]);
    }

    clients.forEach((c) => {
      if (typeof c.lat === "number" && typeof c.lng === "number") {
        const nomAffiche = (c.raisonSociale && c.raisonSociale.trim()) ? c.raisonSociale : c.nom;
        const marker = window.L.marker([c.lat, c.lng]).addTo(markersLayer.current);
        marker.bindTooltip(
          `<div class="map-hover-card"><strong>${escapeHtml(nomAffiche)}</strong><br/>${escapeHtml(c.adresse || "Adresse non renseignée")}</div>`,
          { direction: "top", offset: [0, -34] }
        );
        marker.bindPopup(
          `<strong>${escapeHtml(nomAffiche)}</strong><br/>${escapeHtml(c.adresse || "")}<br/><a href="#" class="map-popup-link">Ouvrir la fiche</a>`
        );
        // On cible précisément la bulle de CE marqueur (via e.popup), plutôt
        // qu'une recherche globale dans la page qui pouvait, à tort, cibler
        // la bulle d'un autre client si plusieurs avaient déjà été ouvertes.
        marker.on("popupopen", (e) => {
          const el = e.popup.getElement();
          const link = el ? el.querySelector(".map-popup-link") : null;
          if (link) link.onclick = (ev) => { ev.preventDefault(); onOpenClient(c.nom); };
        });
        points.push([c.lat, c.lng]);
      }
    });
    if (points.length > 0) {
      mapInstance.current.fitBounds(points, { padding: [30, 30], maxZoom: 12 });
    }
  }, [clients, companyCoords]);

  const nonLocalises = clients.filter((c) => c.adresse && c.adresse.trim() && (c.lat === null));

  return (
    <section className="card">
      <div className="row-between">
        <h3>Carte des secteurs clients</h3>
        {geocoding && <span className="map-geocoding-note">Localisation des adresses en cours…</span>}
      </div>
      <div ref={mapRef} className="clients-map" />
      {nonLocalises.length > 0 && (
        <p className="map-warning">
          <Icon name="alert" size={13} /> {nonLocalises.length} adresse{nonLocalises.length > 1 ? "s" : ""} n'a{nonLocalises.length > 1 ? "ont" : ""} pas pu être localisée{nonLocalises.length > 1 ? "s" : ""} sur la carte (vérifiez leur orthographe dans la fiche client).
        </p>
      )}
    </section>
  );
}

function toLocalISODate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

// Les dates de rapport sont stockées au format français "JJ/MM/AAAA" partout
// dans l'app (facturation, échéances, PDF...). Ces deux fonctions permettent
// d'utiliser un vrai sélecteur <input type="date"> (qui exige du "AAAA-MM-JJ")
// sans rien changer au format de stockage existant.
function frToIso(fr) {
  const parts = (fr || "").split("/");
  if (parts.length !== 3) return "";
  const [j, m, a] = parts;
  return `${a}-${m.padStart(2, "0")}-${j.padStart(2, "0")}`;
}
function isoToFr(iso) {
  const parts = (iso || "").split("-");
  if (parts.length !== 3) return "";
  const [a, m, j] = parts;
  return `${j}/${m}/${a}`;
}

function escapeHtml(str) {
  if (str === null || str === undefined) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function nl2br(str) {
  return escapeHtml(str).replace(/\n/g, "<br/>");
}

// Conclusion et remarques : autrefois du texte simple, désormais mis en forme
// (gras, italique, souligné). Un ancien texte est converti à l'affichage.
const BALISES_MISE_EN_FORME = /<\/?(b|strong|i|em|u|s|p|div|br|ul|ol|li|span|img)\b/i;
function texteEnHtml(valeur) {
  const v = String(valeur || "");
  return BALISES_MISE_EN_FORME.test(v) ? v : nl2br(v);
}
// Champ mis en forme resté vide (« <br> » laissé par l'éditeur) : vide.
function htmlOuVide(html) {
  const v = String(html || "");
  return /<img\b/i.test(v) || v.replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").trim() ? v : "";
}

function tableRowsToHtml(t) {
  const titre = t.nom ? `<h3 class="pdf-table-title">${escapeHtml(t.nom)}</h3>` : "";
  // Titre et tableau sont regroupés dans un bloc insécable : à l'impression,
  // l'ensemble bascule sur la page suivante plutôt que d'être coupé en deux.
  return `<div class="pdf-bloc-insecable">${titre}<table class="pdf-table"><tbody>${t.rows
    .map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`)
    .join("")}</tbody></table></div>`;
}

function tablesAtHtml(tables, checklist, anchor) {
  const validIds = new Set((checklist || []).map((it) => it.id));
  const resolve = (t) => {
    const a = t.afterItemId || "__end__";
    if (a === "__start__" || a === "__end__") return a;
    return validIds.has(a) ? a : "__end__";
  };
  return (tables || []).filter((t) => resolve(t) === anchor).map(tableRowsToHtml).join("");
}

// Rend le matériel installé renseigné dans un rapport de mise en service :
// un tableau de références par matériel (marque, modèle, numéro de série).
function machinesToHtml(machines) {
  if (!machines || machines.length === 0) return "";
  const ligne = (label, u) => {
    if (!u.marque && !u.modele && !u.serie) return "";
    return `<tr><td>${escapeHtml(label)}</td><td>${escapeHtml(u.marque)}</td><td>${escapeHtml(u.modele)}</td><td>${escapeHtml(u.serie)}</td></tr>`;
  };
  let html = `<h3 class="pdf-section-title">Matériel installé</h3>`;
  machines.forEach((m) => {
    const ext = normalizeUnits(m.exterieur);
    const int = normalizeUnits(m.interieur);
    html += `<div class="pdf-bloc-insecable">`;
    html += `<p class="pdf-machine-type"><strong>${escapeHtml(m.type || "")}</strong>${m.date ? ` — installé le ${escapeHtml(m.date)}` : ""}</p>`;
    html += `<table class="pdf-table"><tbody>`;
    html += `<tr><td></td><td><strong>Marque</strong></td><td><strong>Modèle</strong></td><td><strong>N° de série</strong></td></tr>`;
    ext.forEach((u, i) => { html += ligne("Groupe extérieur" + (ext.length > 1 ? " " + (i + 1) : ""), u); });
    int.forEach((u, i) => { html += ligne("Unité intérieure" + (int.length > 1 ? " " + (i + 1) : ""), u); });
    html += `</tbody></table>`;
    ext.forEach((u, i) => {
      const fluide = (u.fluide || "").trim();
      const quantite = (u.quantiteFluide || "").toString().trim();
      if (!fluide && !quantite) return;
      const detail = [fluide, quantite ? quantite.replace(".", ",") + " kg" : ""].filter(Boolean).join(" — ");
      html += `<p class="pdf-charge-fluide"><strong>Charge en fluide${ext.length > 1 ? " (groupe " + (i + 1) + ")" : ""} :</strong> ${escapeHtml(detail)}</p>`;
    });
    html += `</div>`;
  });
  return html;
}

// Rend toutes les checklists du rapport (titre + lignes) avec les tableaux
// ancrés au bon endroit, quel que soit le format de stockage du rapport.
function checklistsToHtml(report) {
  const listes = normalizeChecklists(report);
  const flat = allChecklistItems(listes);
  let html = tablesAtHtml(report.tables, flat, "__start__");
  listes.forEach((cl) => {
    if (cl.nom) html += `<h3 class="pdf-checklist-title">${escapeHtml(cl.nom)}</h3>`;
    html += `<ul class="pdf-checklist${cl.sansStatut ? " sans-statut" : ""}">`;
    (cl.items || []).forEach((it) => {
      html += `<li><strong>${escapeHtml(it.label)}</strong>${cl.sansStatut ? "" : ` — ${it.checked ? "fait" : "non fait"}`}`;
      if (it.detail && !cl.sansDetail) html += `<div class="pdf-detail">${nl2br(it.detail)}</div>`;
      html += `</li>`;
      html += tablesAtHtml(report.tables, flat, it.id);
    });
    html += `</ul>`;
  });
  html += tablesAtHtml(report.tables, flat, "__end__");
  return html;
}

function checklistToHtml(items) {
  if (!items || items.length === 0) return "";
  return `<ul class="pdf-checklist">${items
    .map(
      (it) => `<li><strong>${escapeHtml(it.label)}</strong> — ${it.checked ? "fait" : "non fait"}${
        it.detail ? `<div class="pdf-detail">${nl2br(it.detail)}</div>` : ""
      }</li>`
    )
    .join("")}</ul>`;
}

function base64ToBlob(base64, mime) {
  const byteChars = atob(base64);
  const byteNumbers = new Array(byteChars.length);
  for (let i = 0; i < byteChars.length; i++) byteNumbers[i] = byteChars.charCodeAt(i);
  return new Blob([new Uint8Array(byteNumbers)], { type: mime });
}

function PdfFileModal({ base64, filename, title, onClose }) {
  const [blobUrl, setBlobUrl] = useState(null);

  useEffect(() => {
    const blob = base64ToBlob(base64, "application/pdf");
    const url = URL.createObjectURL(blob);
    setBlobUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [base64]);

  const handleDownload = () => {
    if (!blobUrl) return;
    const link = document.createElement("a");
    link.href = blobUrl;
    link.download = filename || "document.pdf";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleOpenTab = () => {
    if (!blobUrl) return;
    window.open(blobUrl, "_blank");
  };

  return createPortal(
    <div className="pdf-modal-overlay" onClick={onClose}>
      <div className="pdf-modal-box pdf-modal-box-compact" onClick={(e) => e.stopPropagation()}>
        <div className="pdf-modal-toolbar">
          <span className="pdf-modal-title"><Icon name="report" size={16} /> {title || "Document PDF"}</span>
          <button className="btn-ghost small" onClick={onClose}>Fermer</button>
        </div>
        <div className="pdf-modal-fallback">
          <Icon name="report" size={32} />
          <p>{filename || "document.pdf"}</p>
          <p className="pdf-modal-hint">L'aperçu dans la fenêtre n'est pas fiable selon les navigateurs. Téléchargez ou ouvrez le fichier pour le consulter avec votre lecteur PDF habituel.</p>
          <div className="pdf-modal-fallback-actions">
            <button className="btn-primary" onClick={handleDownload} disabled={!blobUrl}>
              <Icon name="download" size={14} /> Télécharger le PDF
            </button>
            <button className="btn-ghost" onClick={handleOpenTab} disabled={!blobUrl}>
              Ouvrir dans un nouvel onglet
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}


function ConfirmationModal({ titre, children, onConfirmer, onAnnuler, libelleConfirmer }) {
  // Rendue à la racine de la page pour passer au-dessus des autres fenêtres.
  return createPortal(
    <div className="pdf-modal-overlay" onClick={onAnnuler}>
      <div className="pdf-modal-box pdf-modal-box-compact" onClick={(e) => e.stopPropagation()}>
        <div className="pdf-modal-toolbar">
          <span className="pdf-modal-title"><Icon name="alert" size={16} /> {titre}</span>
        </div>
        <div className="confirmation-corps">{children}</div>
        <div className="confirmation-actions">
          <button className="btn-ghost" onClick={onAnnuler}>Ne rien changer</button>
          <button className="btn-primary" onClick={onConfirmer}>{libelleConfirmer || "Confirmer"}</button>
        </div>
      </div>
    </div>
  , document.body);
}

// Aperçu PDF dans la fiche du rapport : les photos rangées à part sont
// d'abord rapatriées (une fois par appareil).
function ApercuPdfRapport({ r, settings, clients }) {
  const [html, setHtml] = useState(() => (photosEnLigne(r).length || !JSON.stringify(r).includes(PREFIXE_STOCKAGE) ? buildReportHtml(r, settings, clients) : ""));
  useEffect(() => {
    let actif = true;
    htmlRapportAvecPhotos(r, settings, clients).then((h) => { if (actif) setHtml(h); }).catch(() => {});
    return () => { actif = false; };
  }, [r, settings, clients]);
  if (!html) return <p className="hint">Préparation de l'aperçu…</p>;
  return <iframe className="report-pdf-preview" srcDoc={html} title="Aperçu PDF du rapport" />;
}

// iPhone / iPad (l'iPad se présente comme un Mac tactile). Dans l'appli
// installée sur l'écran d'accueil, l'impression d'un aperçu ne fait rien :
// on y fabrique donc le vrai PDF et on ouvre le menu de partage d'iOS
// (Enregistrer dans Fichiers, Imprimer, AirDrop, Mail…).
const EST_IOS = typeof navigator !== "undefined" &&
  (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));

function nomPdfDepuisHtml(html) {
  const titre = (String(html || "").match(/<title>([^<]*)<\/title>/i) || [])[1] || "Rapport";
  return titre.replace(/&amp;/g, "&").replace(/[\\/:*?"<>|]/g, "-").replace(/\s+/g, " ").trim().slice(0, 120) + ".pdf";
}

function PdfPreviewModal({ html, onClose }) {
  const iframeRef = useRef(null);
  // iOS : le PDF est préparé dès l'ouverture, pour que le partage parte
  // tout de suite au toucher (iOS refuse un partage lancé trop tard).
  const [fichierPdf, setFichierPdf] = useState(null);
  const [etatPdf, setEtatPdf] = useState(EST_IOS ? "preparation" : null); // preparation | pret | erreur
  // Nom du fichier, modifiable avant l'enregistrement (iOS ne permet pas de
  // renommer dans « Enregistrer dans Fichiers »).
  const [nomFichier, setNomFichier] = useState(() => nomPdfDepuisHtml(html).replace(/\.pdf$/i, ""));
  const fichierNomme = () => {
    const nom = (nomFichier || "").replace(/[\\/:*?"<>|]/g, "-").replace(/\s+/g, " ").trim().replace(/\.pdf$/i, "") || "Rapport";
    return fichierPdf && fichierPdf.name !== nom + ".pdf" ? new File([fichierPdf], nom + ".pdf", { type: "application/pdf" }) : fichierPdf;
  };
  useEffect(() => {
    if (!EST_IOS || !html) return undefined;
    let actif = true;
    setEtatPdf("preparation");
    genererPdfBase64(html)
      .then((b64) => {
        if (!actif) return;
        setFichierPdf(new File([base64ToBlob(b64, "application/pdf")], nomPdfDepuisHtml(html), { type: "application/pdf" }));
        setEtatPdf("pret");
      })
      .catch(() => { if (actif) setEtatPdf("erreur"); });
    return () => { actif = false; };
  }, [html]);

  const ouvrirPdf = (fichier) => {
    const url = URL.createObjectURL(fichier);
    const fen = window.open(url, "_blank");
    if (!fen) window.location.assign(url);
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  };

  const handlePrintClick = async () => {
    if (EST_IOS && fichierPdf) {
      const fichier = fichierNomme();
      try {
        if (navigator.canShare && navigator.canShare({ files: [fichier] })) {
          await navigator.share({ files: [fichier], title: fichier.name });
          return;
        }
      } catch (e) {
        if (e && e.name === "AbortError") return; // partage annulé par l'utilisateur
      }
      ouvrirPdf(fichier);
      return;
    }
    const win = iframeRef.current && iframeRef.current.contentWindow;
    if (win) {
      win.focus();
      win.print();
    }
  };
  // Le bouton bleu « Imprimer / Enregistrer en PDF » dans l'aperçu fait la
  // même chose que celui du haut (sur iPad, son impression directe ne marche pas).
  const impressionRef = useRef(handlePrintClick);
  impressionRef.current = handlePrintClick;
  useEffect(() => {
    const recevoir = (e) => {
      if (e.data === "techni-pac-imprimer" && iframeRef.current && e.source === iframeRef.current.contentWindow) impressionRef.current();
    };
    window.addEventListener("message", recevoir);
    return () => window.removeEventListener("message", recevoir);
  }, []);
  const libelleImpression = !EST_IOS
    ? "Imprimer / Enregistrer en PDF"
    : etatPdf === "preparation" ? "Préparation du PDF…" : etatPdf === "erreur" ? "Imprimer" : "Enregistrer / Imprimer le PDF";

  // Rendue à la racine de la page pour passer au-dessus des autres fenêtres.
  return createPortal(
    <div className="pdf-modal-overlay" onClick={onClose}>
      <div className="pdf-modal-box" onClick={(e) => e.stopPropagation()}>
        <div className="pdf-modal-toolbar">
          <span className="pdf-modal-title"><Icon name="report" size={16} /> Aperçu du rapport</span>
          <div className="pdf-modal-actions">
            {EST_IOS && (
              <label className="pdf-nom-fichier" title="Nom du fichier PDF">
                <input value={nomFichier} onChange={(e) => setNomFichier(e.target.value)} aria-label="Nom du fichier PDF" />
                <span>.pdf</span>
              </label>
            )}
            <button className="btn-ghost small" onClick={handlePrintClick} disabled={EST_IOS && etatPdf === "preparation"}>
              <Icon name="download" size={14} /> {libelleImpression}
            </button>
            <button className="btn-ghost small" onClick={onClose}>Fermer</button>
          </div>
        </div>
        <iframe ref={iframeRef} title="Aperçu PDF du rapport" srcDoc={html} className="pdf-modal-iframe" />
      </div>
    </div>
  , document.body);
}

function entetePdfHtml(entreprise) {
  const hasLetterhead = entreprise.nom || entreprise.adresse || entreprise.codePostalVille || entreprise.telephone || entreprise.email || entreprise.siret || entreprise.logo;
  let body = "";
  if (hasLetterhead) {
    body += `<div class="pdf-letterhead">
      ${entreprise.logo ? `<img class="pdf-logo" src="${entreprise.logo}" alt="Logo" />` : ""}
      <div class="pdf-letterhead-text">
        ${entreprise.nom ? `<div class="pdf-company-name">${escapeHtml(entreprise.nom)}</div>` : ""}
        ${entreprise.adresse ? `<div>${escapeHtml(entreprise.adresse)}</div>` : ""}
        ${entreprise.codePostalVille ? `<div>${escapeHtml(entreprise.codePostalVille)}</div>` : ""}
        ${entreprise.telephone ? `<div>${escapeHtml(entreprise.telephone)}</div>` : ""}
        ${entreprise.email ? `<div>${escapeHtml(entreprise.email)}</div>` : ""}
        ${entreprise.siret ? `<div>SIRET : ${escapeHtml(entreprise.siret)}</div>` : ""}
        ${entreprise.attestationCapacite ? `<div>Attestation de capacité n° ${escapeHtml(entreprise.attestationCapacite)}</div>` : ""}
      </div>
    </div>`;
  }

  return body;
}

function documentPdfHtml(titre, body) {
  return `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="UTF-8" />
<title>${titre}</title>
<style>
  @import url('https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@600;700&family=Inter:wght@400;500;600&display=swap');
  * { box-sizing: border-box; }
  body { font-family: 'Inter', -apple-system, sans-serif; color: #1B2733; margin: 0; background: #EEF2F1; }
  .pdf-toolbar { position: sticky; top: 0; background: #fff; padding: 14px 24px; border-bottom: 1px solid #D7DEDD; display: flex; justify-content: flex-end; z-index: 10; }
  .pdf-toolbar button { display: inline-flex; align-items: center; gap: 6px; background: #2F6FA3; color: #fff; border: none; padding: 10px 18px; border-radius: 8px; font-size: 14px; font-weight: 600; cursor: pointer; font-family: 'Inter', sans-serif; }
  .pdf-toolbar button:hover { background: #285f8c; }
  .pdf-page { max-width: 760px; margin: 30px auto; background: #fff; padding: 48px; border-radius: 10px; box-shadow: 0 1px 4px rgba(0,0,0,0.08); }
  h1 { font-family: 'Barlow Condensed', sans-serif; font-size: 28px; font-weight: 700; margin: 0 0 12px; }
  p { font-size: 14px; line-height: 1.55; margin: 0 0 10px; }
  .pdf-field-label { margin: 10px 0 2px; }
  .pdf-letterhead { display: flex; align-items: center; gap: 24px; margin-bottom: 30px; padding-bottom: 28px; border-bottom: 2px solid #1B2733; font-size: 12.5px; color: #4A5860; }
  .pdf-logo { width: 230px; height: 180px; object-fit: contain; object-position: left center; border-radius: 8px; flex-shrink: 0; }
  .pdf-letterhead-text { flex: 1; }
  .pdf-company-name { font-family: 'Barlow Condensed', sans-serif; font-size: 20px; font-weight: 700; color: #1B2733; margin-bottom: 2px; }
  .pdf-checklist-title { font-family: 'Barlow Condensed', sans-serif; font-size: 17px; font-weight: 700; color: #1B2733; margin: 18px 0 2px; text-decoration: underline; text-underline-offset: 3px; }
  .pdf-checklist { list-style: none; padding: 0; margin: 14px 0; }
  .pdf-checklist li { margin-bottom: 10px; font-size: 14px; }
  .pdf-checklist.sans-statut { list-style: disc; padding-left: 20px; }
  .pdf-checklist strong { }
  .pdf-detail { font-size: 12.5px; color: #6D7A80; white-space: pre-wrap; margin-top: 2px; }
  .pdf-charge-fluide { font-size: 13px; margin: 6px 0 2px; }
  .pdf-machine-type { font-size: 13.5px; margin: 12px 0 -6px; }
  .pdf-section-title { font-family: 'Inter', sans-serif; font-size: 16px; font-weight: 700; color: #1B2733; margin: 18px 0 4px; text-decoration: underline; text-underline-offset: 3px; }
  .pdf-texte-libre { font-size: 16px; line-height: 1.55; white-space: pre-wrap; }
  .pdf-texte-libre.pdf-description { white-space: normal; }
  .pdf-table-title { font-family: 'Barlow Condensed', sans-serif; font-size: 16px; font-weight: 700; color: #1B2733; margin: 16px 0 -4px; text-decoration: underline; text-underline-offset: 3px; }
  /* Rien ne doit être coupé au milieu par un changement de page : un tableau,
     un matériel ou une ligne de checklist bascule entier sur la page suivante,
     et un titre ne reste jamais seul en bas de page. */
  .pdf-bloc-insecable { break-inside: avoid; page-break-inside: avoid; }
  .pdf-table-title, .pdf-checklist-title, .pdf-section-title, .pdf-machine-type, .pdf-field-label {
    break-after: avoid; page-break-after: avoid;
  }
  .pdf-checklist li { break-inside: avoid; page-break-inside: avoid; }
  .pdf-table tr { break-inside: avoid; page-break-inside: avoid; }
  .pdf-table { width: 100%; border-collapse: collapse; margin: 12px 0; font-size: 13px; border: 1px solid #C7D0CE; }
  .pdf-table td { border: 1px solid #C7D0CE; padding: 7px 9px; }
  .pdf-description strong { font-weight: 700; }
  .pdf-description u { text-decoration: underline; }
  .pdf-description em { font-style: italic; }
  /* Photo placée dans le texte : toute la largeur au plus, jamais plus haute
     qu'une demi-page, proportions gardées, jamais coupée entre deux pages. */
  .pdf-description img[data-photo] { display: block; width: auto; height: auto; max-width: 100%; max-height: 430px; margin: 10px auto; border-radius: 6px; border: 1px solid #D7DEDD; page-break-inside: avoid; break-inside: avoid; }
  .pdf-photo-annex { page-break-before: always; padding-top: 8px; }
  .pdf-annex-title { font-family: 'Barlow Condensed', sans-serif; font-size: 22px; font-weight: 700; color: #1B2733; margin-bottom: 18px; }
  .pdf-photos-grid { display: block; }
  .pdf-photo-item { break-inside: avoid; margin-bottom: 20px; }
  .pdf-photo-item:nth-child(2n) { page-break-after: always; margin-bottom: 0; }
  .pdf-photo-item img { width: 100%; height: 430px; object-fit: contain; background: #F4F6F5; border-radius: 8px; border: 1px solid #D7DEDD; display: block; }
  .pdf-client-absent { display: inline-block; margin-top: 10px; padding: 14px 22px; border: 2px solid #1B2733; border-radius: 4px; font-family: 'Barlow Condensed', sans-serif; font-size: 20px; font-weight: 700; letter-spacing: .08em; color: #1B2733; }
  .pdf-signatures { display: flex; gap: 40px; margin-top: 34px; padding-top: 18px; border-top: 1px solid #EAEDEC; }
  .pdf-sig { max-width: 210px; max-height: 85px; display: block; margin-top: 6px; }
  .pdf-footer-clause { margin-top: 28px; padding-top: 14px; border-top: 1px solid #EAEDEC; font-size: 11px; line-height: 1.5; color: #8A959A; white-space: pre-wrap; }
  /* À l'impression, garder les fonds (bandeaux foncés des tableaux) comme dans l'aperçu. */
  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  @media print {
    .pdf-toolbar { display: none; }
    body { background: #fff; }
    .pdf-page { box-shadow: none; margin: 0; max-width: 100%; padding: 0 2px; }
  }
</style>
</head>
<body>
  <div class="pdf-toolbar"><button onclick="if (window.parent !== window) { window.parent.postMessage('techni-pac-imprimer', '*'); } else { window.print(); }">Imprimer / Enregistrer en PDF</button></div>
  <div class="pdf-page">${body}</div>
</body>
</html>`;
}

function buildReportHtml(rapportBrut, settings, clients) {
  // Photos placées dans le texte : remises à leur place.
  const pt = rapportBrut?.photosTexte;
  const report = pt ? {
    ...rapportBrut,
    intro: htmlAvecSrcPhotos(rapportBrut.intro, pt),
    description: htmlAvecSrcPhotos(rapportBrut.description, pt),
    descriptionLibre: htmlAvecSrcPhotos(rapportBrut.descriptionLibre, pt),
    conclusion: htmlAvecSrcPhotos(rapportBrut.conclusion, pt),
    remarques: htmlAvecSrcPhotos(rapportBrut.remarques, pt),
  } : rapportBrut;
  const entreprise = settings?.entreprise || {};
  let body = "";

  body += entetePdfHtml(entreprise);

  body += `<h1>${escapeHtml(labelType(report.type))}</h1>`;
  if (settings?.technicien?.nom) body += `<p><strong>Technicien :</strong> ${escapeHtml(settings.technicien.nom)}</p>`;
  body += `<p><strong>Client :</strong> ${escapeHtml(nomAffiche(report.client, clients))}</p>`;
  const adresseSite = adresseDuRapport(report, clients);
  if (adresseSite) body += `<p><strong>Adresse du site :</strong> ${escapeHtml(adresseSite)}</p>`;
  body += `<p><strong>Date :</strong> ${escapeHtml(report.date)}</p>`;
  body += `<p><strong>Installation :</strong> ${escapeHtml(report.installation)}</p>`;

  if (report.type === "mise_en_service") {
    if (report.intro) body += `<p class="pdf-field-label"><strong>Objet :</strong></p><div class="pdf-description">${report.intro}</div>`;
    body += machinesToHtml(report.machines);
    if (report.descriptionLibre) body += `<p class="pdf-field-label"><strong>Description :</strong></p><div class="pdf-description">${report.descriptionLibre}</div>`;
    body += checklistsToHtml(report);
    if (htmlOuVide(report.conclusion)) body += `<h3 class="pdf-section-title">Conclusion</h3><div class="pdf-texte-libre pdf-description">${texteEnHtml(report.conclusion)}</div>`;
    if (htmlOuVide(report.remarques)) body += `<h3 class="pdf-section-title">Remarques</h3><div class="pdf-texte-libre pdf-description">${texteEnHtml(report.remarques)}</div>`;
  } else if (report.type === "entretien") {
    if (report.intro) body += `<p class="pdf-field-label"><strong>Objet :</strong></p><div class="pdf-description">${report.intro}</div>`;
    body += machinesToHtml(report.machines);
    if (report.descriptionLibre) body += `<p class="pdf-field-label"><strong>Description :</strong></p><div class="pdf-description">${report.descriptionLibre}</div>`;
    body += checklistsToHtml(report);
    if (htmlOuVide(report.conclusion)) body += `<h3 class="pdf-section-title">Conclusion</h3><div class="pdf-texte-libre pdf-description">${texteEnHtml(report.conclusion)}</div>`;
    if (htmlOuVide(report.remarques)) body += `<h3 class="pdf-section-title">Remarques</h3><div class="pdf-texte-libre pdf-description">${texteEnHtml(report.remarques)}</div>`;
  } else {
    // Le contenu vient de l'éditeur riche interne (gras/italique/souligné), déjà en HTML de confiance.
    if (report.intro) body += `<p class="pdf-field-label"><strong>Objet :</strong></p><div class="pdf-description">${report.intro}</div>`;
    body += machinesToHtml(report.machines);
    if (report.description) body += `<p class="pdf-field-label"><strong>Description :</strong></p><div class="pdf-description">${report.description}</div>`;
    body += checklistsToHtml(report);
    if (htmlOuVide(report.conclusion)) body += `<h3 class="pdf-section-title">Conclusion</h3><div class="pdf-texte-libre pdf-description">${texteEnHtml(report.conclusion)}</div>`;
    if (htmlOuVide(report.remarques)) body += `<h3 class="pdf-section-title">Remarques</h3><div class="pdf-texte-libre pdf-description">${texteEnHtml(report.remarques)}</div>`;
    if (report.pieces) body += `<p><strong>Pièces utilisées :</strong> ${escapeHtml(report.pieces)}</p>`;
  }

  // Fluide frigorigène chargé ou récupéré (traçabilité F-Gas).
  const opsFluide = fluidesValides(report);
  if (opsFluide.length) {
    body += `<h3 class="pdf-section-title">Fluide frigorigène</h3><ul class="pdf-texte-libre">` + opsFluide.map((o) => {
      const kgTxt = Number(nombreFr(o.kg)).toLocaleString("fr-FR", { maximumFractionDigits: 3 });
      const teq = ((nombreFr(o.kg) * (FLUIDES[o.fluide]?.prg || 0)) / 1000).toLocaleString("fr-FR", { maximumFractionDigits: 3 });
      return `<li>${o.operation === "charge" ? "Charge" : "Récupération"} : ${kgTxt} kg de ${escapeHtml(o.fluide)} (${teq} t éq. CO2)${o.bouteilleNumero ? ` — bouteille n° ${escapeHtml(o.bouteilleNumero)}` : ""}</li>`;
    }).join("") + `</ul>`;
  }

  if (report.signatureTech || report.signatureClient || report.clientAbsent) {
    body += `<div class="pdf-signatures">
      <div><strong>Signature technicien</strong><br/>${report.signatureTech ? `<img class="pdf-sig" src="${report.signatureTech}" />` : "Non signée"}</div>
      <div><strong>Signature client</strong><br/>${report.clientAbsent ? `<div class="pdf-client-absent">CLIENT ABSENT</div>` : report.signatureClient ? `<img class="pdf-sig" src="${report.signatureClient}" />` : "Non signée"}</div>
    </div>`;
  }

  if (entreprise.clausePied && entreprise.clausePied.trim()) {
    body += `<div class="pdf-footer-clause">${nl2br(entreprise.clausePied.trim())}</div>`;
  }

  if (report.photos && report.photos.length > 0) {
    body += `<div class="pdf-photo-annex">
      <h2 class="pdf-annex-title">Annexe — Photos de l'intervention</h2>
      <div class="pdf-photos-grid">
        ${report.photos.map((src) => `<div class="pdf-photo-item"><img src="${src}" /></div>`).join("")}
      </div>
    </div>`;
  }

  return documentPdfHtml(`${escapeHtml(labelType(report.type))} — ${escapeHtml(nomAffiche(report.client, clients))}`, body);
}

/* ---------- PDF du contrat de maintenance ----------
   Le contrat est écrit en vrai texte dans le PDF (pdfmake), et non
   photographié comme les rapports : net à tous les zooms, texte
   sélectionnable et recherchable, fichier très léger.
   Reprend les modèles validés : même suite d'articles, version particulier
   ou version B2B, pour la PAC air/air et la PAC air/eau. */

// Le module des polices n'a pas la même forme selon la façon dont pdfmake est
// chargé (bundle navigateur ou paquet npm) : on retient le premier candidat
// qui contient réellement des polices.
function extraireVfsPdfMake(polices) {
  const candidats = [
    polices?.pdfMake?.vfs,
    polices?.default?.pdfMake?.vfs,
    polices?.vfs,
    polices?.default?.vfs,
    polices?.default,
    polices,
  ];
  return candidats.find((c) => c && typeof c === "object" && Object.keys(c).some((k) => /\.ttf$/i.test(k))) || null;
}

async function chargerPdfMake() {
  const mod = await import("pdfmake/build/pdfmake");
  const polices = await import("pdfmake/build/vfs_fonts");
  const pdfMake = mod.default || mod;
  const vfs = extraireVfsPdfMake(polices);
  if (vfs) {
    if (typeof pdfMake.addVirtualFileSystem === "function") pdfMake.addVirtualFileSystem(vfs);
    pdfMake.vfs = vfs;
  }
  if (!pdfMake.vfs) throw new Error("Polices pdfmake introuvables (vfs_fonts). Vérifier que « pdfmake » est bien installé.");
  return pdfMake;
}

// Longueur approximative du texte d'un bloc, pour décider s'il peut rester
// d'un seul tenant sur une page.
function longueurTexte(noeud) {
  if (noeud == null) return 0;
  if (typeof noeud === "string") return noeud.length;
  if (Array.isArray(noeud)) return noeud.reduce((n, x) => n + longueurTexte(x), 0);
  if (typeof noeud === "object") {
    return ["text", "stack", "ul", "columns", "table", "body"].reduce(
      (n, cle) => n + (cle in noeud ? longueurTexte(noeud[cle]) : 0),
      0
    );
  }
  return 0;
}

const CADRE_TABLEAU = {
  hLineWidth: () => 0.6,
  vLineWidth: () => 0.6,
  hLineColor: () => "#C7D0CE",
  vLineColor: () => "#C7D0CE",
  paddingLeft: () => 7,
  paddingRight: () => 7,
  paddingTop: () => 5,
  paddingBottom: () => 5,
};

const CADRE_MATERIEL = {
  hLineWidth: () => 0.6,
  vLineWidth: () => 0.6,
  hLineColor: () => "#C7D0CE",
  vLineColor: () => "#C7D0CE",
  paddingLeft: () => 10,
  paddingRight: () => 10,
  paddingTop: () => 8,
  paddingBottom: () => 8,
};

function ligneMaterielPdf(label, valeur) {
  if (!valeur) return null;
  return {
    columns: [
      { text: label + " :", width: 180, style: "matLabel" },
      { text: String(valeur), style: "matValeur" },
    ],
    columnGap: 6,
    margin: [0, 1, 0, 1],
  };
}

function blocsMaterielPdf(machines, type, extra) {
  const conf = TYPES_CONTRAT.find((t) => t.id === type) || TYPES_CONTRAT[0];
  const blocs = [];
  let numExt = 0;
  let numInt = 0;
  const cadre = (lignes) => ({
    unbreakable: true,
    margin: [0, 0, 0, 8],
    table: { widths: ["*"], body: [[{ stack: lignes.filter(Boolean) }]] },
    layout: CADRE_MATERIEL,
  });

  (machines || []).forEach((m) => {
    normalizeUnits(m.exterieur).forEach((u) => {
      if (!u.marque && !u.modele && !u.serie && !u.puissance) return;
      numExt += 1;
      const fluide = [
        String(u.fluide || "").trim(),
        u.quantiteFluide ? String(u.quantiteFluide).replace(".", ",") + " kg" : "",
      ]
        .filter(Boolean)
        .join(" — ");
      blocs.push(
        cadre([
          { text: "Groupe extérieur " + numExt, style: "matTitre" },
          ligneMaterielPdf("Marque", u.marque),
          ligneMaterielPdf("Modèle", u.modele),
          ligneMaterielPdf("Numéro de série", u.serie),
          ligneMaterielPdf(conf.puissance, u.puissance),
          ligneMaterielPdf("Type et charge de fluide frigorigène", fluide),
        ])
      );
    });
    normalizeUnits(m.interieur).forEach((u) => {
      if (!u.marque && !u.modele && !u.serie) return;
      numInt += 1;
      blocs.push(
        cadre([
          { text: conf.interieurLabel + " " + numInt, style: "matTitre" },
          ligneMaterielPdf("Marque", u.marque),
          ligneMaterielPdf("Modèle", u.modele),
          ligneMaterielPdf("Numéro de série", u.serie),
        ])
      );
    });
  });

  if (numInt > 0 && conf.compteLabel) {
    blocs.unshift({
      text: [{ text: conf.compteLabel + " : ", bold: true }, { text: String(numInt) }],
      style: "texte",
      margin: [0, 0, 0, 8],
    });
  }
  if (extra && (extra.ballonEcs || extra.emetteurs)) {
    blocs.push(
      cadre([
        ligneMaterielPdf("Ballon ECS associé (marque / volume)", extra.ballonEcs),
        ligneMaterielPdf("Type d'émetteurs de chauffage", extra.emetteurs),
      ])
    );
  }
  return blocs.length > 0 ? blocs : [{ text: "Aucun matériel renseigné.", style: "texte" }];
}

function definitionContrat(contrat, client, settings) {
  const entreprise = settings?.entreprise || {};
  const conf = TYPES_CONTRAT.find((t) => t.id === contrat.typeContrat) || TYPES_CONTRAT[0];
  const pro = !!contrat.b2b;
  const cle = pro ? "b2b" : "b2c";
  const clientNom = client.raisonSociale || client.nom || "";

  const LONGUEUR_MAX_INSECABLE = 1800;
  let n = 0;
  const contenu = [];

  const para = (t) => ({ text: String(t || ""), style: "texte" });
  const puces = (liste) => ({ ul: liste.map((x) => String(x)), style: "texte", margin: [0, 2, 0, 8] });
  const tableauChamps = (lignes) => ({
    table: {
      widths: [190, "*"],
      body: lignes
        .filter(Boolean)
        .map(([label, valeur]) => [
          { text: String(label), style: "champLabel" },
          { text: String(valeur || ""), style: "champValeur" },
        ]),
    },
    layout: CADRE_TABLEAU,
    margin: [0, 6, 0, 10],
  });
  const article = (titre, blocs) => {
    n += 1;
    const corps = Array.isArray(blocs) ? blocs : [blocs];
    const entete = { text: "Article " + n + " — " + titre, style: "article" };
    // Un article court, fait uniquement de texte et de listes, reste d'un seul
    // tenant. Dès qu'il contient des tableaux ou des blocs matériel, sa hauteur
    // n'a plus de rapport avec sa longueur : on laisse alors la page se
    // remplir, en gardant seulement le titre collé à son premier bloc (chaque
    // bloc matériel et chaque ligne de tableau restant insécable de son côté).
    const simple = corps.every((b) => b && (typeof b.text !== "undefined" || b.ul));
    if (simple && longueurTexte(corps) <= LONGUEUR_MAX_INSECABLE) {
      contenu.push({ stack: [entete, ...corps], unbreakable: true });
      return;
    }
    contenu.push({ stack: [entete, corps[0]], unbreakable: true });
    corps.slice(1).forEach((bloc) => contenu.push(bloc));
  };

  /* En-tête */
  if (entreprise.logo) {
    contenu.push({ image: entreprise.logo, fit: [200, 110], alignment: "center", margin: [0, 0, 0, 10] });
  }
  contenu.push({ text: ("Contrat de maintenance" + (pro ? " B2B" : "")).toUpperCase(), style: "titre" });
  contenu.push({
    text: conf.label + (contrat.reference ? " — n° " + contrat.reference : ""),
    style: "sousTitre",
  });

  /* Les parties */
  contenu.push({
    unbreakable: true,
    stack: [
      { text: "Le Prestataire", style: "article", margin: [0, 6, 0, 2] },
      tableauChamps([
        ["Raison sociale", entreprise.nom],
        entreprise.formeJuridique ? ["Forme juridique et capital", entreprise.formeJuridique] : null,
        ["Adresse du siège", [entreprise.adresse, entreprise.codePostalVille].filter(Boolean).join(" ")],
        ["Téléphone", entreprise.telephone],
        ["Email", entreprise.email],
        ["SIRET", entreprise.siret],
        ["Attestation de capacité fluides frigorigènes n°", entreprise.attestationCapacite],
        ["Représenté par", settings?.technicien?.nom],
      ]),
      { text: "Ci-après dénommé « le Prestataire »,", style: "denomination" },
      { text: "ET", style: "et" },
    ],
  });
  contenu.push({
    unbreakable: true,
    stack: [
      { text: "Le Client", style: "article", margin: [0, 6, 0, 2] },
      tableauChamps([
        ["Nom / raison sociale", clientNom],
        client.raisonSociale && client.nom ? ["Représenté par", client.nom] : null,
        ["Adresse", client.adresse],
        ["Téléphone", client.tel],
        ["Email", client.email],
        client.siren ? ["SIREN", client.siren] : null,
        client.tva ? ["N° TVA intracommunautaire", client.tva] : null,
      ]),
      { text: "Ci-après dénommé « le Client »,", style: "denomination" },
      { text: "Il a été convenu ce qui suit :", style: "texte", bold: true, margin: [0, 8, 0, 0] },
    ],
  });

  /* Articles */
  article("Objet du contrat", para(CONTRAT_OBJET[conf.id]));

  article("Désignation de l'installation (matériel concerné)", [
    {
      text: [{ text: "Adresse d'installation : ", bold: true }, { text: contrat.adresseSite || client.adresse || "" }],
      style: "texte",
      margin: [0, 0, 0, 8],
    },
    ...blocsMaterielPdf(contrat.machines, conf.id, { ballonEcs: contrat.ballonEcs, emetteurs: contrat.emetteurs }),
  ]);

  article("Nature et périodicité des prestations", [
    tableauChamps([
      ["Nombre de visites d'entretien programmées", String(contrat.visites || "1")],
      ["Périodicité", textePeriodicite(contrat.periodicite, contrat.mois)],
    ]),
    para("Lors de chaque visite, le Prestataire s'engage à réaliser notamment :"),
    puces(CONTRAT_PRESTATIONS[conf.id]),
    para(CONTRAT_MENTION_REGLEMENTAIRE[conf.id]),
  ]);

  article("Obligations du Prestataire", puces(CONTRAT_OBLIGATIONS_PRESTATAIRE));
  article("Obligations du Client", puces(CONTRAT_OBLIGATIONS_CLIENT[cle]));
  article(pro ? "Reconduction tacite" : "Reconduction tacite : information légale", para(CONTRAT_RECONDUCTION[cle]));
  article("Exclusions", para(CONTRAT_EXCLUSIONS));

  const ht = nombreDepuisSaisie(contrat.montantHT);
  const taux = nombreDepuisSaisie(contrat.tauxTva);
  const ttc = ht !== null && taux !== null ? ht * (1 + taux / 100) : null;
  const libelleTva =
    (TAUX_TVA.find((t) => t.valeur === String(contrat.tauxTva)) || {}).libelle ||
    (taux !== null ? montantLisible(taux) + " %" : "");
  article("Prix et modalités de paiement", [
    tableauChamps([
      ["Prix annuel de l'entretien (HT)", ht !== null ? montantLisible(ht) + " €" : ""],
      ["TVA applicable", libelleTva],
      ["Prix annuel TTC", ttc !== null ? montantLisible(ttc) + " €" : ""],
      ["Modalités et échéance de paiement", contrat.modalitesPaiement],
    ]),
    para("Le prix est révisable chaque année à la date anniversaire du contrat, selon les modalités convenues entre les parties."),
  ]);

  article("Durée et reconduction", [
    tableauChamps([
      ["Date de début du contrat", dateFrDepuisIso(contrat.dateDebut)],
      ["Durée initiale", String(contrat.duree || "1") + " an" + (Number(contrat.duree) > 1 ? "s" : "")],
    ]),
    para(
      pro
        ? "Les modalités de reconduction tacite du présent contrat sont précisées à l'article 6 ci-avant."
        : "Les dispositions légales applicables en cas de reconduction tacite du présent contrat sont reproduites à l'article 6 ci-avant."
    ),
  ]);

  article("Résiliation", para(CONTRAT_RESILIATION));
  if (!pro) article("Droit de rétractation", para(CONTRAT_RETRACTATION));
  article("Fluides frigorigènes et environnement", para(CONTRAT_FLUIDES));
  article("Protection des données personnelles", para(CONTRAT_RGPD));
  article("Révision du prix du contrat", [
    para(CONTRAT_REVISION_INTRO),
    { text: "P = P0 × (S / S0)", style: "formule" },
    puces(CONTRAT_REVISION_PUCES),
    para(CONTRAT_REVISION_FIN),
  ]);

  if (!pro) {
    article("Médiation et réclamations", [
      para(CONTRAT_MEDIATION),
      tableauChamps([
        ["Médiateur de la consommation compétent", entreprise.mediateurNom || MEDIATEUR_DEFAUT.nom],
        ["Coordonnées / site internet du médiateur", entreprise.mediateurCoordonnees || MEDIATEUR_DEFAUT.coordonnees],
      ]),
    ]);
  }

  article("Droit applicable et juridiction compétente", para(CONTRAT_DROIT_APPLICABLE));

  if (contrat.conditionsParticulieres && contrat.conditionsParticulieres.trim()) {
    article("Conditions particulières", para(contrat.conditionsParticulieres.trim()));
  }

  /* Signatures */
  const lieu = contrat.lieu || entreprise.codePostalVille || "";
  const dateSig = dateFrDepuisIso(contrat.dateSignature) || dateFrDepuisIso(contrat.dateDebut);
  const caseSignature = (role, nom, image) => ({
    stack: [
      { text: role, style: "sigRole" },
      { text: nom + " — « Lu et approuvé »", style: "sigNom" },
      image
        ? { image, fit: [190, 80], margin: [0, 4, 0, 0] }
        : { text: " ", margin: [0, 34, 0, 0] },
      { canvas: [{ type: "line", x1: 0, y1: 0, x2: 190, y2: 0, lineWidth: 0.6, lineColor: "#C7D0CE" }], margin: [0, 4, 0, 0] },
    ],
    width: "*",
  });
  contenu.push({
    unbreakable: true,
    stack: [
      { text: "Signatures", style: "article" },
      {
        table: {
          widths: [60, "*", 30, "*"],
          body: [[
            { text: "Fait à", style: "champLabel" },
            { text: lieu, style: "champValeur" },
            { text: "le", style: "champLabel" },
            { text: dateSig, style: "champValeur" },
          ]],
        },
        layout: CADRE_TABLEAU,
        margin: [0, 6, 0, 8],
      },
      para("En deux exemplaires originaux, dont un remis à chaque partie. Le Client reconnaît avoir reçu un exemplaire du présent contrat avant sa signature."),
      {
        columns: [
          caseSignature("Pour le Prestataire", settings?.technicien?.nom || entreprise.nom || "", contrat.signatureTech),
          caseSignature("Pour le Client", clientNom, contrat.signatureClient),
        ],
        columnGap: 30,
        margin: [0, 8, 0, 0],
      },
      contrat.signatureClient
        ? { text: "Signé électroniquement le " + dateSig + " par " + clientNom + ".", style: "mention" }
        : { text: "" },
    ],
  });

  if (entreprise.clausePied && entreprise.clausePied.trim()) {
    contenu.push({ text: entreprise.clausePied.trim(), style: "piedClause", margin: [0, 18, 0, 0] });
  }

  return {
    info: { title: "Contrat de maintenance — " + clientNom, author: entreprise.nom || "" },
    pageSize: "A4",
    pageMargins: [40, 38, 40, 48],
    content: contenu,
    footer: (page, total) => ({
      columns: [
        { text: "Contrat de maintenance — " + conf.label, style: "pied" },
        { text: "Page " + page + " / " + total, style: "pied", alignment: "right" },
      ],
      margin: [40, 12, 40, 0],
    }),
    defaultStyle: { font: "Roboto", fontSize: 10, color: "#1B2733", lineHeight: 1.3 },
    styles: {
      titre: { fontSize: 20, bold: true, alignment: "center", margin: [0, 0, 0, 2] },
      sousTitre: { fontSize: 12.5, color: "#2F6FA3", alignment: "center", margin: [0, 0, 0, 14] },
      article: { fontSize: 11.5, bold: true, decoration: "underline", margin: [0, 14, 0, 4] },
      texte: { fontSize: 10, color: "#26323B", margin: [0, 0, 0, 6] },
      champLabel: { fontSize: 9.5, color: "#4A5860" },
      champValeur: { fontSize: 9.5, bold: true },
      matTitre: { fontSize: 10.5, bold: true, decoration: "underline", margin: [0, 0, 0, 4] },
      matLabel: { fontSize: 9.5, color: "#4A5860" },
      matValeur: { fontSize: 9.5, bold: true },
      denomination: { fontSize: 9, italics: true, color: "#4A5860", margin: [0, 0, 0, 4] },
      et: { fontSize: 10, bold: true, alignment: "center", margin: [0, 6, 0, 2] },
      formule: { fontSize: 12, bold: true, alignment: "center", margin: [0, 6, 0, 8] },
      sigRole: { fontSize: 10, bold: true },
      sigNom: { fontSize: 9, color: "#6D7A80", margin: [0, 1, 0, 0] },
      mention: { fontSize: 8.5, color: "#6D7A80", margin: [0, 10, 0, 0] },
      piedClause: { fontSize: 8, color: "#8A959A" },
      pied: { fontSize: 8, color: "#8A959A" },
    },
  };
}

async function genererContratPdfBase64(contrat, client, settings) {
  const pdfMake = await chargerPdfMake();
  const document = pdfMake.createPdf(definitionContrat(contrat, client, settings));
  return await new Promise((ok, ko) => {
    try {
      document.getBase64((base64) => ok(base64));
    } catch (e) {
      ko(e);
    }
  });
}

/* ---------- CSS ---------- */
const css = `
@import url('https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&family=Barlow+Condensed:wght@500;600;700&display=swap');

/* ---------------------------------------------------------------------------
   Thème — toutes les couleurs de l'application passent par ces variables.
   Les valeurs claires sont la référence ; le bloc sombre ne fait que les
   redéfinir, si bien qu'aucune règle plus bas n'a besoin de connaître le thème.
   Le choix est posé sur <html data-theme="..."> et retenu par appareil.
--------------------------------------------------------------------------- */
:root {
  --fond: #EEF2F1;
  --carte: #FFFFFF;
  --fond-doux: #F6F8F7;
  --survol: #EEF1F0;

  --encre: #1B2733;
  --encre-2: #4A5860;
  --encre-3: #6D7A80;
  --encre-4: #8A959A;
  --encre-5: #A2ACAF;

  --trait: #D7DEDD;
  --trait-clair: #EAEDEC;
  --trait-fonce: #C6D0D0;

  --bleu: #2F6FA3;
  --bleu-fonce: #285F8C;
  --bleu-clair: #EAF1F7;
  --bleu-clair-2: #D9E6F0;

  --vert: #3F8F5F;
  --vert-fonce: #357A51;
  --vert-clair: #E2F1E7;

  --rouge: #C0392B;
  --rouge-fonce: #942920;
  --rouge-clair: #FBE3E1;
  --rouge-clair-2: #D9776C;

  --orange: #D9762B;
  --orange-fonce: #B45F1D;
  --orange-clair: #FBEADB;

  --jaune: #D9A62B;
  --jaune-clair: #F7ECD3;
  --violet: #7E57A8;
  --violet-clair: #E9E0F3;
  --vacances-1: #FF5FB0;
  --vacances-2: #E6007E;
  --vacances-encre: #FFFFFF;
  --daikin-clair: #EDF6FD;

  --charge-1: #B9E0C6;
  --charge-2: #F3DCA4;
  --charge-3: #D3C0EA;
  --charge-4: #F3BEB7;
  --charge-daikin: #CFE6F8;

  --nav: #1B2733;
  --nav-encre: #8FA0A8;
  --nav-encre-clair: #E7ECEB;
  --nav-survol: #263341;

  --inverse: #1B2733;
  --sur-inverse: #FFFFFF;
  --sur-couleur: #FFFFFF;

  --ombre-carte: 0 1px 2px rgba(27,39,51,0.04);
  color-scheme: light;
}

[data-theme="sombre"] {
  --fond: #141B22;
  --carte: #1C252E;
  --fond-doux: #202A34;
  --survol: #27323D;

  --encre: #E7ECEB;
  --encre-2: #C2CCD2;
  --encre-3: #9AA7AE;
  --encre-4: #7A868D;
  --encre-5: #68747B;

  --trait: #2C3842;
  --trait-clair: #242E37;
  --trait-fonce: #3A4752;

  --bleu: #5C9BD1;
  --bleu-fonce: #4B87BB;
  --bleu-clair: #22303D;
  --bleu-clair-2: #2A3B4A;

  --vert: #5FAF7F;
  --vert-fonce: #4E9B6C;
  --vert-clair: #1F3A2B;

  --rouge: #E0695B;
  --rouge-fonce: #C9574A;
  --rouge-clair: #3C2320;
  --rouge-clair-2: #D9776C;

  --orange: #E8873A;
  --orange-fonce: #D1762C;
  --orange-clair: #3A2A1B;

  --jaune: #E0B44F;
  --jaune-clair: #3A3220;
  --violet: #A98BD1;
  --violet-clair: #2E2742;
  --vacances-1: #FF4FA8;
  --vacances-2: #D4006F;
  --vacances-encre: #FFFFFF;
  --daikin-clair: #27455F;

  --charge-1: #2A6B45;
  --charge-2: #6B5418;
  --charge-3: #463573;
  --charge-4: #6E2E26;
  --charge-daikin: #1E5A85;

  --nav: #0E141A;
  --nav-encre: #96A4AD;
  --nav-encre-clair: #E7ECEB;
  --nav-survol: #1F2A34;

  --inverse: #E7ECEB;
  --sur-inverse: #141B22;
  --sur-couleur: #FFFFFF;

  --ombre-carte: 0 1px 3px rgba(0,0,0,0.3);
  color-scheme: dark;
}

* { box-sizing: border-box; }
.app {
  display: flex;
  min-height: 100vh;
  background: var(--fond);
  font-family: var(--police);
  color: var(--encre);
}

.sidebar {
  width: 220px;
  flex-shrink: 0;
  background: var(--nav);
  color: var(--nav-encre);
  display: flex;
  flex-direction: column;
  padding: 20px 14px;
}
/* La marque est le premier repère de l'écran : sur une barre sombre elle a
   besoin d'être franchement posée, pas seulement présente. */
.brand {
  display: flex; align-items: center; gap: 11px;
  padding: 4px 4px 16px; margin-bottom: 12px;
  border-bottom: 1px solid rgba(255,255,255,0.1);
}
.brand-mark {
  width: 44px; height: 44px; border-radius: 11px; flex-shrink: 0;
  background: linear-gradient(135deg, #3B86C4, #E8873A);
  display: flex; align-items: center; justify-content: center;
  font-family: var(--police-titre); font-weight: 700; font-size: 19px;
  color: #FFFFFF; letter-spacing: 0.5px;
  box-shadow: 0 2px 10px rgba(59,134,196,0.35);
}
.brand-name { font-family: var(--police-titre); font-weight: 700; font-size: 21px; letter-spacing: 0.6px; line-height: 1.1; color: var(--nav-encre-clair); }
.brand-sub { font-size: 10.5px; color: var(--nav-encre); margin-top: 1px; text-transform: uppercase; letter-spacing: 0.6px; }

nav { display: flex; flex-direction: column; gap: 2px; }
.navbtn {
  display: flex; align-items: center; gap: 10px;
  background: transparent; border: none; color: var(--encre-5);
  padding: 10px 12px; border-radius: 7px; font-size: 14px; font-weight: 500;
  cursor: pointer; text-align: left; transition: background 0.15s, color 0.15s; position: relative;
}
.navbtn:hover { background: var(--nav-survol); color: var(--sur-couleur); }
.navbtn.active { background: var(--bleu); color: var(--sur-couleur); }
.nav-badge { margin-left: auto; background: var(--orange); color: var(--sur-couleur); font-size: 10.5px; font-weight: 700; padding: 1px 6px; border-radius: 10px; }
.sidebar-foot { margin-top: auto; font-size: 11px; color: var(--encre-3); padding: 10px 6px 0; }
.logout-link { background: none; border: none; color: var(--nav-encre); font-size: 11px; text-decoration: underline; cursor: pointer; padding: 0; margin-top: 6px; }
.logout-link:hover { color: var(--sur-couleur); }

/* --- Écran d'accueil (toujours sur fond de ciel sombre, quel que soit le thème) --- */
.bienvenue { position: fixed; inset: 0; z-index: 3000; -webkit-transform: translateZ(0); transform: translateZ(0); isolation: isolate; will-change: opacity; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 18px; text-align: center; padding: calc(24px + env(safe-area-inset-top)) 24px calc(24px + env(safe-area-inset-bottom)); overflow: hidden; color: #E7ECEB; font-family: var(--police); cursor: pointer; -webkit-tap-highlight-color: transparent; user-select: none; -webkit-user-select: none;
  background: radial-gradient(120% 70% at 50% 108%, var(--b-lueur) 0%, transparent 62%), linear-gradient(180deg, #16212B 0%, #1B2733 55%, #22303D 100%); }
.bienvenue.matin { --b-lueur: rgba(232,135,58,0.55); --b-astre: #F4B15F; --b-halo: rgba(244,177,95,0.45); }
.bienvenue.journee { --b-lueur: rgba(92,155,209,0.45); --b-astre: #F7D27A; --b-halo: rgba(247,210,122,0.4); }
.bienvenue.soir { --b-lueur: rgba(126,87,168,0.45); --b-astre: #DCE3EA; --b-halo: rgba(220,227,234,0.25); }
.bienvenue-astre { position: absolute; left: 50%; width: 80px; height: 80px; margin-left: -40px; border-radius: 50%; background: var(--b-astre); box-shadow: 0 0 50px 18px var(--b-halo), 0 0 140px 50px var(--b-halo); opacity: 0.95; bottom: calc(40px + env(safe-area-inset-bottom)); transform: translateY(calc(130px + env(safe-area-inset-bottom))); animation: b-leve 3.6s cubic-bezier(.25,.6,.25,1) forwards; }
.bienvenue-mark { width: 88px; height: 88px; border-radius: 20px; background: linear-gradient(135deg, #3B86C4, #E8873A); display: flex; align-items: center; justify-content: center; font-family: var(--police-titre); font-weight: 700; font-size: 36px; letter-spacing: 0.5px; color: #fff; box-shadow: 0 6px 30px rgba(232,135,58,0.35); transform: scale(0); animation: b-rebond 1.2s cubic-bezier(.3,1.35,.5,1) 0.35s forwards; }
.bienvenue-salut { font-family: var(--police-titre); font-weight: 700; font-size: 46px; line-height: 1.1; letter-spacing: 0.4px; min-height: 1.15em; max-width: 12ch; margin-top: 4px; }
.bienvenue-mot { white-space: nowrap; }
.bienvenue-curseur { display: inline-block; width: 3px; height: 0.85em; background: #E8873A; vertical-align: -0.06em; margin-left: 4px; animation: b-clignote 0.8s steps(1) infinite; }
.bienvenue-puces { display: flex; flex-direction: column; gap: 10px; align-items: center; min-height: 140px; }
.bienvenue-puce { font-size: 15px; padding: 8px 16px; border-radius: 999px; background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.12); opacity: 0; transform: translateY(10px); animation: b-monte 0.9s cubic-bezier(.2,.7,.3,1) forwards; }
.bienvenue-puce b { color: #E8873A; font-weight: 600; }
.bienvenue-puce.meteo b { color: #F2C14E; }
.bienvenue-puce.ecouter { background: rgba(232,135,58,0.18); border-color: rgba(232,135,58,0.5); font-weight: 600; animation: b-monte 0.6s ease-out forwards, b-pulse 1.6s ease-in-out 0.6s infinite; }
.bienvenue-onde { display: flex; gap: 5px; align-items: flex-end; height: 18px; margin-top: 2px; }
.bienvenue-onde i { width: 4px; border-radius: 2px; background: #E8873A; animation: b-onde 0.9s ease-in-out infinite; }
.bienvenue-onde i:nth-child(2) { animation-delay: 0.15s; }
.bienvenue-onde i:nth-child(3) { animation-delay: 0.3s; }
.bienvenue.sortie-douce { opacity: 0; transition: opacity 1.1s ease-in-out; }
.bienvenue.sortie-rapide { opacity: 0; transition: opacity 0.25s ease-in; }
.bienvenue.immobile *, .bienvenue.immobile { animation-duration: 0.01s !important; animation-delay: 0s !important; }
@media (prefers-reduced-motion: reduce) { .bienvenue *, .bienvenue { animation-duration: 0.01s !important; animation-delay: 0s !important; } }
@keyframes b-leve { to { transform: translateY(0); } }
html.accueil-ouvert .app, html.accueil-ouvert .fond-degrade, html.accueil-ouvert .micro-flottant, html.accueil-ouvert .app-loading { visibility: hidden; }
@keyframes b-rebond { to { transform: scale(1); } }
@keyframes b-monte { to { opacity: 1; transform: translateY(0); } }
@keyframes b-clignote { 50% { opacity: 0; } }
@keyframes b-pulse { 50% { box-shadow: 0 0 0 6px rgba(232,135,58,0.15); } }
@keyframes b-onde { 0%, 100% { height: 5px; } 50% { height: 18px; } }
.reglages-accueil { display: flex; flex-direction: column; gap: 8px; margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--trait-clair); }
.reglages-accueil .btn-ghost.small { align-self: flex-start; margin-top: 2px; }
.choix-voix { display: flex; flex-direction: column; gap: 6px; margin-top: 4px; }
.choix-voix select { width: 100%; max-width: 420px; }
.app-loading { min-height: 100vh; display: flex; align-items: center; justify-content: center; background: var(--fond); }
.app-loading-box { display: flex; flex-direction: column; align-items: center; gap: 14px; color: var(--encre-3); font-family: var(--police); font-size: 14px; }
.app-loading-box .brand-mark { width: 48px; height: 48px; font-size: 18px; }

.main { flex: 1; padding: 32px 40px; max-width: 1100px; min-width: 0; }

.mobile-topbar { display: none; }
.mobile-menu-btn, .mobile-close-btn { background: transparent; border: none; color: inherit; cursor: pointer; padding: 4px; display: flex; }
.mobile-close-btn { margin-left: auto; }
.mobile-nav-overlay { display: none; }

.page-head { margin-bottom: 22px; }
.header-actions { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.clients-map { width: 100%; height: 480px; border-radius: 10px; margin-top: 12px; z-index: 1; }
.map-geocoding-note { font-size: 12.5px; color: var(--encre-3); font-style: italic; }
.map-warning { display: flex; align-items: center; gap: 6px; font-size: 12.5px; color: var(--orange-fonce); margin-top: 10px; }
.map-popup-link { color: var(--bleu); font-weight: 600; }
.map-hover-card { font-size: 12.5px; line-height: 1.4; }
.page-head h1 { font-family: var(--police-titre); font-size: 30px; font-weight: 700; margin: 0 0 4px; letter-spacing: 0.2px; }
.page-head p { margin: 0; color: var(--encre-3); font-size: 14px; }
.row-between { display: flex; justify-content: space-between; align-items: flex-end; }

.gauges { display: flex; gap: 20px; margin-bottom: 26px; flex-wrap: wrap; }
.monthly-recap-grid { display: flex; gap: 16px; flex-wrap: wrap; }
.monthly-recap-item { flex: 1; min-width: 130px; text-align: center; padding: 16px 10px; background: var(--fond-doux); border-radius: 10px; }
.monthly-recap-value { font-family: var(--police-titre); font-size: 34px; font-weight: 700; color: var(--encre); line-height: 1; }
.monthly-recap-label { font-size: 12.5px; color: var(--encre-3); margin-top: 4px; }
.jauge { background: var(--carte); border: 1px solid var(--trait); border-radius: 12px; padding: 14px 20px 16px; flex: 1; min-width: 140px; text-align: center; }
.jauge-clickable { cursor: pointer; transition: border-color 0.15s, transform 0.1s; }
.jauge-clickable:hover { border-color: var(--bleu); }
.jauge-clickable:active { transform: scale(0.98); }
.jauge-val { font-family: var(--police-titre); font-size: 28px; font-weight: 700; margin-top: -6px; }
.jauge-label { font-size: 12.5px; color: var(--encre-3); margin-top: 2px; }
.jauge-piste { stroke: var(--trait-fonce); }
.jauge-aiguille { stroke: var(--encre); }
.jauge-pivot { fill: var(--encre); }
.jauge-grad-debut { stop-color: var(--bleu); }
.jauge-grad-fin { stop-color: var(--orange); }

.grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; }

.card { background: var(--carte); border: 1px solid var(--trait); border-radius: 12px; padding: 20px 22px; margin-bottom: 20px; }
.card h3 { font-family: var(--police-titre); font-size: 18px; font-weight: 600; margin: 0 0 14px; }
.card h4 { font-size: 13px; font-weight: 600; margin: 0 0 8px; color: var(--encre-2); text-transform: uppercase; letter-spacing: 0.4px; }
.total-ligne { display: flex; align-items: baseline; justify-content: flex-end; gap: 8px; flex-wrap: wrap; margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--trait-clair); font-size: 14px; color: var(--encre-2); }
.total-ligne strong { font-family: var(--police-titre); font-size: 20px; font-weight: 700; color: var(--rouge); }
.total-ligne-ok strong { color: var(--vert); }
.month-group { margin-bottom: 18px; }
.month-group:last-child { margin-bottom: 0; }
.month-heading { font-family: var(--police-titre); font-size: 15px; font-weight: 600; color: var(--bleu); margin: 0 0 6px; padding-bottom: 4px; border-bottom: 1px solid var(--trait-clair); text-transform: none; letter-spacing: 0; }
.report-month-group { margin-bottom: 28px; }
.report-month-title { font-family: var(--police-titre); font-size: 24px; font-weight: 700; color: var(--encre); margin: 0 0 14px; padding-bottom: 6px; border-bottom: 2px solid var(--encre); }
.report-day-group { margin-bottom: 16px; }
.report-day-title { font-size: 13px; font-weight: 600; color: var(--encre-3); text-transform: capitalize; margin: 0 0 8px; }
.mt { margin-top: 18px; }

.list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
.row { display: flex; align-items: center; gap: 12px; padding: 10px 8px; border-radius: 8px; }
.row.clickable { cursor: pointer; }
.row.clickable:hover { background: var(--fond-doux); }
.row.selected { background: var(--bleu-clair); }
.row.done .row-title { text-decoration: line-through; color: var(--encre-4); }
.row-title { font-size: 14.5px; font-weight: 600; }
.report-tech { font-size: 11.5px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.3px; color: var(--bleu); margin-bottom: 3px; }
.form-technicien { margin-bottom: 14px; }
.row-sub { font-size: 12.5px; color: var(--encre-3); margin-top: 1px; }
.grow { flex: 1; }

.pill { display: inline-flex; align-items: center; gap: 4px; font-size: 11.5px; font-weight: 600; padding: 4px 9px; border-radius: 20px; border: none; white-space: nowrap; }
.pill-cold { background: var(--bleu-clair); color: var(--bleu); }
.pill-warm { background: var(--orange-clair); color: var(--orange-fonce); }
.pill-ok { background: var(--vert-clair); color: var(--vert); }
.pill-alert { background: var(--rouge-clair); color: var(--rouge); }
.pill-todo { background: var(--orange-clair); color: var(--orange-fonce); }
.hint.alerte { display: inline-flex; align-items: center; gap: 5px; color: var(--rouge); font-weight: 500; }
.hint.alerte svg { flex-shrink: 0; }
.mt-xs { margin-top: 5px; }
.entreprise-fermee { margin-left: 8px; font-size: 10.5px; }
.pill-pennylane { background: var(--bleu-clair); color: var(--bleu); font-size: 11px; margin-left: 8px; padding: 2px 8px; }
.pennylane-error-pill { margin-left: 8px; font-size: 11px; padding: 2px 8px; display: inline-flex; align-items: center; gap: 4px; cursor: help; }
.row-actions { display: flex; align-items: center; gap: 8px; }
.row-delete-hover { margin-left: auto; opacity: 0; transition: opacity 0.15s ease; flex-shrink: 0; }
.row:hover .row-delete-hover { opacity: 1; }
.pill-muted { background: var(--fond-doux); color: var(--encre-4); }
.pill-clickable { cursor: pointer; }

.check-circle {
  width: 22px; height: 22px; border-radius: 50%; border: 2px solid var(--trait-fonce); background: var(--carte);
  display: flex; align-items: center; justify-content: center; cursor: pointer; flex-shrink: 0; color: white;
}
.check-circle.checked { background: var(--vert); border-color: var(--vert); }
.check-circle.small { width: 20px; height: 20px; }

.btn-primary {
  display: inline-flex; align-items: center; gap: 6px;
  background: var(--bleu); color: var(--sur-couleur); border: none; padding: 10px 16px;
  border-radius: 8px; font-size: 14px; font-weight: 600; cursor: pointer;
}
.btn-primary:hover { background: var(--bleu-fonce); }
.btn-primary:disabled { background: var(--trait-fonce); cursor: not-allowed; }
.btn-primary.small { padding: 6px 12px; font-size: 12.5px; margin-top: 8px; margin-right: 8px; }
.report-card-valide { border-left: 3px solid var(--vert); }
.btn-ghost { display: inline-flex; align-items: center; gap: 6px; background: transparent; border: 1px solid var(--trait); padding: 9px 15px; border-radius: 8px; font-size: 14px; cursor: pointer; color: var(--encre-2); }
.btn-ghost.small { padding: 6px 12px; font-size: 12.5px; display: inline-flex; align-items: center; gap: 5px; margin-top: 8px; margin-right: 8px; }
.btn-small { background: var(--inverse); color: var(--sur-inverse); border: none; padding: 7px 12px; border-radius: 7px; font-size: 12.5px; font-weight: 600; cursor: pointer; }
.devis-actions { display: flex; align-items: center; gap: 8px; }
.btn-valide { background: var(--vert); }
.btn-valide:hover { background: var(--vert-fonce); }
.icon-btn { background: transparent; border: none; color: var(--rouge-fonce); cursor: pointer; padding: 6px; flex-shrink: 0; }

.mini-calendar { margin-bottom: 20px; max-width: 520px; padding: 18px 20px; }
.mini-calendar-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
.mini-calendar-header .icon-btn { color: var(--bleu); padding: 3px; }
.mini-calendar-title { font-family: var(--police-titre); font-weight: 600; font-size: 18px; color: var(--encre); text-transform: capitalize; }
.mini-calendar-grid { display: grid; grid-template-columns: repeat(7, 1fr); gap: 4px; }
.mini-calendar-weekdays { margin-bottom: 2px; }
.mini-calendar-weekday { text-align: center; font-size: 11.5px; font-weight: 600; color: var(--encre-4); text-transform: uppercase; padding: 4px 0; }
.mini-calendar-cell { position: relative; aspect-ratio: 1; display: flex; align-items: center; justify-content: center; border: none; background: transparent; border-radius: 8px; font-size: 15px; color: var(--encre-2); cursor: default; }
.mini-calendar-cell.clickable-day { cursor: pointer; }
.mini-calendar-cell.clickable-day:hover { background: var(--survol); }
.mini-calendar-cell.empty { visibility: hidden; }
.mini-calendar-cell.is-today { font-weight: 700; color: var(--encre); box-shadow: inset 0 0 0 1.5px var(--bleu); }

/* Calendrier — la charge de la journée monte depuis le bas de la case, la
   journée DAIKIN descend depuis le haut : les deux se superposent sans se
   gêner. La journée consultée garde ses dégradés et reçoit un liseré, pour
   que sa charge reste lisible. */
.mini-calendar-cell.has-task { cursor: pointer; color: var(--encre); font-weight: 600; overflow: hidden; }
.mini-calendar-cell.charge-1 { background-image: linear-gradient(to top, var(--charge-1) 0%, transparent 92%); }
.mini-calendar-cell.charge-2 { background-image: linear-gradient(to top, var(--charge-2) 0%, transparent 92%); }
.mini-calendar-cell.charge-3 { background-image: linear-gradient(to top, var(--charge-3) 0%, transparent 92%); }
.mini-calendar-cell.charge-4 { background-image: linear-gradient(to top, var(--charge-4) 0%, transparent 92%); }

.mini-calendar-cell.est-daikin { background-image: linear-gradient(to bottom, var(--charge-daikin) 0%, transparent 70%); }
.mini-calendar-cell.est-daikin.charge-1 { background-image: linear-gradient(to top, var(--charge-1) 0%, transparent 92%), linear-gradient(to bottom, var(--charge-daikin) 0%, transparent 70%); }
.mini-calendar-cell.est-daikin.charge-2 { background-image: linear-gradient(to top, var(--charge-2) 0%, transparent 92%), linear-gradient(to bottom, var(--charge-daikin) 0%, transparent 70%); }
.mini-calendar-cell.est-daikin.charge-3 { background-image: linear-gradient(to top, var(--charge-3) 0%, transparent 92%), linear-gradient(to bottom, var(--charge-daikin) 0%, transparent 70%); }
.mini-calendar-cell.est-daikin.charge-4 { background-image: linear-gradient(to top, var(--charge-4) 0%, transparent 92%), linear-gradient(to bottom, var(--charge-daikin) 0%, transparent 70%); }

.mini-calendar-cell.clickable-day:hover { background-color: var(--survol); }
.mini-calendar-cell.is-selected { box-shadow: inset 0 0 0 2.5px var(--bleu); color: var(--encre); font-weight: 700; }

.mini-calendar-ech { width: 15px; height: 11px; border-radius: 3px; display: inline-block; border: 1px solid var(--trait); }
.mini-calendar-ech.charge-1 { background: var(--charge-1); }
.mini-calendar-ech.charge-2 { background: var(--charge-2); }
.mini-calendar-ech.charge-3 { background: var(--charge-3); }
.mini-calendar-ech.charge-4 { background: var(--charge-4); }
.mini-calendar-ech.daikin { background: var(--charge-daikin); }
.mini-calendar-ech.vacances { background: linear-gradient(135deg, var(--vacances-1), var(--vacances-2)); }
.mini-calendar-grid .mini-calendar-cell.est-vacances { background-image: linear-gradient(160deg, var(--vacances-1) 0%, var(--vacances-2) 100%); color: var(--vacances-encre); font-weight: 600; }
.mini-calendar-grid .mini-calendar-cell.est-vacances.has-task { box-shadow: inset 0 -3px 0 var(--rouge-clair-2); }
.bandeau-vacances { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 12px 14px; margin: 6px 0 10px; border-radius: 10px; background-image: linear-gradient(135deg, var(--vacances-1), var(--vacances-2)); color: var(--vacances-encre); }
.bandeau-vacances-texte { display: flex; flex-direction: column; gap: 2px; font-size: 14px; }
.bandeau-vacances .tache-notes { color: inherit; background: rgba(255,255,255,0.2); }
.bandeau-vacances .groupe-modifier button { background: #FFFFFF; }
.bandeau-vacances .btn-action.modifier { color: #6A3D99; border-color: #FFFFFF; }
.pill-plusieurs-jours { margin-left: 8px; background: var(--violet-clair); color: var(--violet); font-size: 11.5px; padding: 2px 8px; }
.case-vacances { font-size: 14px; font-weight: 600; }
.alerte-vacances { margin: 4px 0 12px; padding: 10px 12px; border-radius: 8px; background-image: linear-gradient(135deg, var(--vacances-1), var(--vacances-2)); color: var(--vacances-encre); font-size: 13.5px; }

.mini-calendar-legend { display: flex; gap: 14px; justify-content: center; margin-top: 14px; font-size: 11.5px; color: var(--encre-3); flex-wrap: wrap; }
.mini-calendar-legend span { display: inline-flex; align-items: center; gap: 4px; }
.planning-day-flash { animation: planningFlash 1.4s ease; }
@keyframes planningFlash {
  0% { box-shadow: 0 0 0 3px var(--bleu); }
  100% { box-shadow: 0 0 0 0px transparent; }
}

.filters { display: flex; gap: 8px; margin-bottom: 16px; }
.filter-btn { background: var(--carte); border: 1px solid var(--trait); padding: 7px 13px; border-radius: 20px; font-size: 13px; cursor: pointer; color: var(--encre-2); }
.filter-btn.active { background: var(--inverse); color: var(--sur-inverse); border-color: var(--inverse); }

.report-card, .fiche-ancre { scroll-margin-top: 14px; }
.report-card-head { display: flex; align-items: center; gap: 12px; cursor: pointer; }
.report-card-title { flex: 1; }
.chevron { font-size: 20px; color: var(--encre-4); width: 20px; text-align: center; }
.report-card-body { margin-top: 16px; padding-top: 16px; border-top: 1px solid var(--trait-clair); }
.report-card-actions { display: flex; justify-content: flex-end; margin-bottom: 10px; }
.report-view-tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--trait-clair); margin-bottom: 16px; }
.report-view-tab { background: transparent; border: none; border-bottom: 2px solid transparent; padding: 8px 4px; margin-right: 18px; font-size: 13.5px; font-weight: 600; color: var(--encre-3); cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
.report-view-tab.active { color: var(--bleu); border-bottom-color: var(--bleu); }
.report-pdf-preview { width: 100%; height: 720px; border: 1px solid var(--trait-clair); border-radius: 8px; background: var(--carte); }
.remarque { font-size: 13.5px; color: var(--encre-2); line-height: 1.5; background: var(--fond-doux); padding: 10px 12px; border-radius: 8px; }
.rte-render strong { font-weight: 700; }
.rte-render u { text-decoration: underline; }
.rte-render em { font-style: italic; }

.section-title { font-size: 13.5px; font-weight: 700; color: var(--encre); margin: 14px 0 4px; text-decoration: underline; text-underline-offset: 3px; }
.texte-libre { white-space: pre-wrap; }
.texte-libre.rte-render { white-space: normal; }
.mini-table-block { margin-bottom: 12px; }
.mini-table-title { font-family: var(--police-titre); font-size: 15px; font-weight: 600; color: var(--bleu); margin-bottom: 3px; text-decoration: underline; text-underline-offset: 3px; }
.mini-table { width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 12px; }
.mini-table td, .mini-table th { padding: 6px 8px; border-bottom: 1px solid var(--survol); text-align: left; }
.mini-table td:first-child, .mini-table th:first-child { color: var(--encre-3); }
.mini-table th { font-size: 11.5px; text-transform: uppercase; letter-spacing: 0.3px; color: var(--encre-4); }

.machine-block { margin-bottom: 16px; padding: 12px; border: 1px solid var(--trait-clair); border-radius: 8px; }
.section-toggle-bar { background: var(--fond-doux); border: 1px solid var(--trait); border-radius: 8px; padding: 11px 14px; font-size: 13.5px; font-weight: 600; }
.section-toggle-bar:hover { border-color: var(--bleu); color: var(--bleu); }
.machine-section-toggle { display: flex; align-items: center; justify-content: space-between; width: 100%; background: transparent; border: none; padding: 0; cursor: pointer; color: var(--encre); }
.machine-title { font-size: 13.5px; font-weight: 600; margin-bottom: 6px; color: var(--encre); }
.machine-date { font-weight: 400; color: var(--encre-3); }
/* --- Paramètres en rubriques dépliables --- */
.card.rubrique { padding: 0; margin-bottom: 10px; overflow: hidden; scroll-margin-top: 14px; }
.rubrique-tete, .modele-tete { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 12px; background: transparent; border: 0; padding: 16px 18px; text-align: left; cursor: pointer; color: var(--encre); font: inherit; -webkit-tap-highlight-color: transparent; }
.rubrique-tete:hover, .modele-tete:hover { background: var(--survol); }
.rubrique-titres { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.rubrique-titre { font-family: var(--police-titre); font-size: 19px; font-weight: 600; letter-spacing: 0.2px; }
.rubrique-resume { font-size: 13px; color: var(--encre-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.rubrique-chevron { flex-shrink: 0; display: inline-flex; color: var(--encre-3); transition: transform 0.2s ease; }
.rubrique.ouverte > .rubrique-tete .rubrique-chevron, .modele-repliable.ouvert > .modele-tete .rubrique-chevron { transform: rotate(180deg); }
.rubrique.ouverte > .rubrique-tete { border-bottom: 1px solid var(--trait-clair); }
.rubrique-corps { padding: 18px 18px 20px; }
/* Les blocs déjà « carte » (Gmail, OneDrive...) se fondent dans leur rubrique. */
.rubrique-corps > .card { border: 0; padding: 0; margin: 0; background: transparent; box-shadow: none; }
.rubrique-corps > .card > h3:first-child { display: none; }
.modele-repliable { border: 1px solid var(--trait); border-radius: 10px; background: var(--fond-doux); margin-bottom: 10px; overflow: hidden; }
.modele-tete { padding: 12px 14px; }
.modele-nom { font-weight: 600; font-size: 15px; }
.modele-repliable.ouvert > .modele-tete { border-bottom: 1px solid var(--trait); }
.modele-corps { padding: 14px; }
.modele-corps .table-editor { padding: 0; margin: 0; background: transparent; overflow-x: auto; }
.modele-corps .form-grid { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
.modele-corps label input, .modele-corps label select { width: 100%; min-width: 0; }
.modele-corps .checklist-tpl-row input { min-width: 0; }
@media (max-width: 560px) { .modele-corps .form-grid { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 760px) { .rubrique { scroll-margin-top: calc(70px + env(safe-area-inset-top, 0px)); } }
.machine-editor-card { background: var(--fond-doux); border-color: var(--trait); margin-bottom: 12px; }
.machine-editor-card .machine-section-toggle { font-size: 14px; font-weight: 600; }
.machine-editor-card .machine-editor { margin-top: 14px; }
.unit-block { padding: 12px; background: var(--carte); border: 1px solid var(--trait-clair); border-radius: 8px; margin-bottom: 10px; }

.aero-tete { display: flex; gap: 8px; align-items: center; margin-bottom: 10px; }
.aero-titre { flex: 1; font-weight: 700; }
.aero-piece { border: 1px solid var(--trait); border-radius: 12px; padding: 10px; margin-bottom: 10px; }
.aero-piece-champs { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) minmax(0, 1fr) auto; gap: 8px; align-items: end; margin-bottom: 8px; }
.aero-piece-champs label { display: flex; flex-direction: column; gap: 4px; font-size: 0.85em; min-width: 0; }
.aero-piece-champs input { width: 100%; box-sizing: border-box; }
.aero-grilles select { width: 100%; min-width: 120px; }
.aero-num { text-align: center; width: 48px; }
.aero-sans { display: block; text-align: center; opacity: 0.5; }
.aero-total td { font-weight: 700; text-align: left; padding: 6px 8px 6px 18px; }
.aero-total td:first-child { text-align: right; }
.aero-global { display: flex; flex-wrap: wrap; gap: 6px 16px; margin-top: 10px; padding: 10px; border-radius: 10px; background: var(--surface-2, rgba(255,255,255,0.05)); }
.aero-global strong { width: 100%; }
@media (max-width: 640px) { .aero-piece-champs { grid-template-columns: 1fr 1fr; } .aero-piece-champs label:first-child { grid-column: 1 / -1; } }
.fct-tete { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.fct-titre { flex: 1; font-weight: 700; }
.fct-ajout { display: block; margin: 0 0 12px; }
.fct-titre-fixe { flex: 1; font-size: 1.05em; padding: 6px 2px; }
.fct-table { width: 100%; margin-bottom: 6px; }
.fct-table td { padding: 3px 4px; }
.fct-table .aero-total td, .fct-table .aero-total td:first-child { text-align: left; padding: 8px 4px; }
.fct-lib { width: 50%; }
.fct-unite { width: 70px; opacity: 0.8; }
.fct-unite-input { width: 70px; }
.daikin-recherche { width: 100%; box-sizing: border-box; margin-bottom: 10px; }
.daikin-ajout-tableau { width: 100%; justify-content: center; border-style: dashed; margin: 4px 0 12px; }
.daikin-modeles { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 10px; }
.daikin-modele { display: flex; align-items: stretch; gap: 4px; }
.daikin-modele .icon-btn { align-self: center; }
.daikin-modele-choix { flex: 1; display: flex; align-items: center; gap: 12px; text-align: left; font: inherit; color: var(--encre); background: var(--carte); border: 1.5px solid var(--trait); border-radius: 14px; padding: 14px; cursor: pointer; }
.daikin-modele-choix:hover { border-color: var(--bleu); }
.daikin-modele-choix > svg { color: var(--bleu); flex-shrink: 0; }
.daikin-modele-choix span { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.daikin-modele-choix small { font-size: 12.5px; color: var(--encre-5, #888); }
.daikin-modele-choix.vide { border-style: dashed; }
.daikin-fiche-tete { display: flex; align-items: center; gap: 10px; margin-bottom: 14px; flex-wrap: wrap; }
.daikin-titre { flex: 1; min-width: 200px; font-size: 18px; font-weight: 700; }
.daikin-champs { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 10px 14px; margin-bottom: 16px; }
.daikin-fiche .table-editor { margin: 16px 0; padding-top: 12px; border-top: 1px solid var(--trait); }
.daikin-actions { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-top: 18px; }
.filtres-contrat { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-bottom: 14px; }
.filtre-contrat { display: flex; align-items: center; gap: 12px; text-align: left; font: inherit; color: var(--encre); background: var(--carte); border: 1.5px solid var(--trait); border-radius: 16px; padding: 14px 16px; cursor: pointer; transition: border-color .15s, box-shadow .15s, transform .1s; }
.filtre-contrat:active { transform: scale(.985); }
.filtre-contrat-nombre { font-size: 30px; font-weight: 800; line-height: 1; min-width: 40px; text-align: center; }
.filtre-contrat-libelle { font-size: 15px; line-height: 1.25; }
.filtre-contrat.tous .filtre-contrat-nombre { color: var(--bleu); }
.filtre-contrat.sous .filtre-contrat-nombre { color: var(--vert); }
.filtre-contrat.sans .filtre-contrat-nombre { color: var(--orange, #e08a2c); }
.filtre-contrat.tous.actif { border-color: var(--bleu); box-shadow: 0 0 0 3px color-mix(in srgb, var(--bleu) 22%, transparent); }
.filtre-contrat.sous.actif { border-color: var(--vert); box-shadow: 0 0 0 3px color-mix(in srgb, var(--vert) 22%, transparent); }
.filtre-contrat.sans.actif { border-color: var(--orange, #e08a2c); box-shadow: 0 0 0 3px color-mix(in srgb, var(--orange, #e08a2c) 22%, transparent); }
@media (max-width: 600px) {
  .filtres-contrat { gap: 8px; }
  .filtre-contrat { flex-direction: column; align-items: center; text-align: center; gap: 6px; padding: 12px 6px; }
  .filtre-contrat-nombre { font-size: 26px; min-width: 0; }
  .filtre-contrat-libelle { font-size: 12.5px; }
}
.recherche-client { position: relative; display: flex; align-items: center; margin-bottom: 10px; }
.recherche-client input { width: 100%; padding-right: 36px; }
.recherche-client .icon-btn { position: absolute; right: 4px; color: var(--encre-3); }
.recherche-rapports { margin: 4px 0 8px; }
.recherche-planning { margin: 4px 0 12px; }
.verif-client { margin: 12px 0 4px; padding: 14px 16px; border-radius: 14px; border: 1px solid var(--orange, #E8873A); background: rgba(232,135,58,0.12); }
.verif-client p { margin: 6px 0; }
.verif-client-titre { display: flex; align-items: center; gap: 8px; font-weight: 700; }
.verif-client-choix { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
.recherche-planning input::-webkit-search-cancel-button { display: none; }
.resultats-planning h3 { margin-bottom: 6px; }
.resultats-planning .list > li.row { gap: 14px; align-items: center; }
.resultats-planning .list > li.passe { opacity: 0.7; }
.resultat-date { display: flex; flex-direction: column; align-items: center; min-width: 46px; padding: 6px 4px; border-radius: 12px; background: var(--acc-doux, var(--fond-doux)); color: var(--acc-texte, var(--encre)); line-height: 1.1; }
.resultat-jour, .resultat-mois { font-size: 11.5px; text-transform: capitalize; }
.resultat-num { font-size: 19px; font-weight: 700; }
.memoire-liste { list-style: none; margin: 8px 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.memoire-liste li { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border-radius: 10px; background: var(--fond-doux); font-size: 14.5px; }
.memoire-ajout { display: flex; gap: 8px; margin-top: 8px; }
.memoire-ajout input { flex: 1; min-width: 0; }
.recherche-rapports input::-webkit-search-cancel-button { display: none; }
.client-detail-actions { display: flex; gap: 8px; }
.fiche-bandeau { gap: 12px; }
.fiche-bandeau-nom { font-family: var(--police-titre); font-size: 18px; font-weight: 600; color: var(--encre); }
.fiche-bandeau-contact { display: block; font-size: 13px; font-weight: 400; color: var(--encre-3); margin-top: 1px; }
.fiche-actions-row { margin-top: 12px; }
.fiche-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 14px 22px; margin: 14px 0 4px; }
.fiche-item { display: flex; flex-direction: column; gap: 2px; padding-bottom: 8px; border-bottom: 1px solid var(--survol); }
.fiche-label { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.3px; color: var(--encre-4); }
.fiche-value { font-size: 14px; color: var(--encre); word-break: break-word; }
.fiche-value.vide { color: var(--encre-5); font-style: italic; }
.client-raison-sociale { font-size: 13px; color: var(--encre-3); margin-top: 2px; }
.entretien-annuel-badge { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 600; padding: 6px 12px; border-radius: 8px; margin: 10px 0; }
.entretien-annuel-badge.ok { background: var(--vert-clair); color: var(--vert-fonce); }
.entretien-annuel-badge.todo { background: var(--orange-clair); color: var(--orange-fonce); }
.entretien-annuel-badge.neutral { background: var(--survol); color: var(--encre-3); }
.entretien-annuel-badge.late { background: var(--rouge-clair); color: var(--rouge); }
.contrat-dot.late { background: var(--rouge); }
.contrat-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-left: 8px; vertical-align: middle; }
.contrat-dot.ok { background: var(--vert); }
.contrat-dot.todo { background: var(--orange); }
.contrat-dot.neutral { background: var(--encre-5); }
.btn-contrat { border-color: var(--bleu); color: var(--bleu); }
.btn-danger { border-color: var(--rouge-clair-2); color: var(--rouge); }
.btn-danger:hover { background: var(--rouge-clair); }
.delete-confirm-group { display: inline-flex; gap: 6px; align-items: center; }
.btn-danger-solid { background: var(--rouge); color: var(--sur-couleur); border: none; }
.btn-danger-solid:hover { background: var(--rouge-fonce); }
.contract-box { background: var(--fond-doux); border: 1px solid var(--trait); border-radius: 10px; padding: 14px 16px; margin-bottom: 16px; }
.contract-templates { display: flex; gap: 8px; flex-wrap: wrap; }
.contract-templates-group { display: flex; flex-direction: column; gap: 6px; }
.contract-templates-label { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.3px; color: var(--encre-4); }
.contrat-creer { display: flex; flex-direction: column; gap: 6px; align-items: flex-start; padding-bottom: 14px; margin-bottom: 12px; border-bottom: 1px solid var(--trait); }
.contrat-creer .hint { margin: 0; }
.contrat-modeles-vierges { opacity: 0.9; }
.fenetre-box { height: auto; max-width: 760px; max-height: 92vh; display: flex; flex-direction: column; }
.fenetre-titre { min-width: 0; align-items: flex-start; }
.fenetre-titre > svg { margin-top: 3px; flex-shrink: 0; }
.fenetre-sous-titre { display: block; font-family: var(--police); font-size: 12.5px; font-weight: 400; color: var(--encre-3); margin-top: 2px; }
.fenetre-actions { padding: 10px 16px; border-bottom: 1px solid var(--trait); flex-shrink: 0; }
.fenetre-actions .report-card-actions, .fenetre-actions .client-detail-actions { margin: 0; display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-start; }
.fenetre-corps { padding: 16px 18px 20px; flex: 1 1 auto; min-height: 0; overflow-y: auto; -webkit-overflow-scrolling: touch; overscroll-behavior: contain; }
.fenetre-corps > .form-card { background: none; border: 0; box-shadow: none; padding: 0; margin: 0; border-radius: 0; -webkit-backdrop-filter: none; backdrop-filter: none; }
.fenetre-formulaire { max-width: 900px; }
@media (max-width: 780px) { .fenetre-formulaire { height: calc(100dvh - 24px); } }
.fenetre-abandon { display: inline-flex; gap: 6px; flex-shrink: 0; }
.fenetre-avertissement { padding: 8px 16px; font-size: 13px; font-weight: 600; color: var(--rouge, #E05A5A); background: rgba(224,90,90,0.10); border-bottom: 1px solid var(--trait); flex-shrink: 0; }
.fenetre-corps .report-card-body { margin-top: 0; padding-top: 0; border-top: 0; }
@media (max-width: 780px) { .fenetre-box { max-height: calc(100dvh - 24px); } }
.contrat-modal-box { height: auto; max-width: 720px; max-height: 92vh; display: flex; flex-direction: column; }
.contrat-form-corps { padding: 18px 20px 4px; flex: 1 1 auto; min-height: 0; overflow-y: auto; -webkit-overflow-scrolling: touch; }
.contrat-form-actions { padding: 0 20px 18px; margin-top: 10px; flex-shrink: 0; }
.contrat-machines { display: flex; flex-direction: column; gap: 2px; margin-bottom: 6px; }
.contrat-machine-ligne { margin-bottom: 6px; }
.contrat-ttc { font-weight: 600; color: var(--bleu); margin: -6px 0 10px; }
.montant-ttc { display: block; font-weight: 600; color: var(--bleu); margin-top: 6px; }
.contrat-reference { margin: 2px 0 12px; }
.contrat-clauses { width: 100%; font-family: inherit; font-size: 13px; line-height: 1.5; padding: 12px; border: 1px solid var(--trait); border-radius: 8px; background: var(--fond); color: var(--encre); margin: 8px 0 4px; }
.btn-b2b { border-color: var(--orange); color: var(--orange-fonce); }
.btn-b2b:hover { background: var(--orange-clair); }
.contract-import { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.contract-status { display: inline-flex; align-items: center; gap: 6px; font-size: 12.5px; color: var(--vert); background: var(--vert-clair); padding: 5px 10px; border-radius: 20px; }
.contract-view-link { background: none; border: none; color: var(--bleu); text-decoration: underline; font-size: 12.5px; cursor: pointer; padding: 0; margin-left: 4px; }
.contrats-liste { display: flex; flex-direction: column; gap: 6px; margin-bottom: 12px; }
.contrat-ligne { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--encre); background: var(--vert-clair); border-radius: 10px; padding: 7px 10px; }
.contrat-ligne > svg { color: var(--vert); flex-shrink: 0; }
.contrat-ligne-nom { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.contrat-ligne .contract-view-link { margin-left: 2px; }
.fiche-item-large { grid-column: 1 / -1; }
.fiche-contrats { display: flex; flex-direction: column; gap: 6px; margin-top: 4px; }
.fiche-contrat { display: flex; align-items: center; gap: 8px; text-align: left; font: inherit; font-size: 13.5px; color: var(--encre); background: var(--fond-doux, var(--survol)); border: 1px solid var(--trait); border-radius: 10px; padding: 8px 10px; cursor: pointer; }
.fiche-contrat > svg { color: var(--bleu); flex-shrink: 0; }
.charge-fluide { font-size: 12.5px; color: var(--encre-2); margin: 6px 0 2px; display: flex; flex-direction: column; gap: 2px; }
.charge-fluide strong { color: var(--encre); }
.machine-photos { display: flex; gap: 16px; margin-top: 10px; flex-wrap: wrap; }
.machine-photo-item { display: flex; flex-direction: column; align-items: center; gap: 4px; }
.machine-photo-item img { width: 110px; height: 90px; object-fit: cover; border-radius: 8px; border: 1px solid var(--trait); }
.machine-photo-item span { font-size: 11px; color: var(--encre-3); }

.single-photo-field { margin-bottom: 16px; }
.single-photo-preview { position: relative; display: inline-block; }
.single-photo-preview img { width: 140px; height: 100px; object-fit: cover; border-radius: 8px; border: 1px solid var(--trait); display: block; }
.single-photo-preview .icon-btn { position: absolute; top: 4px; right: 4px; background: rgba(255,255,255,0.9); border-radius: 50%; padding: 4px; }

.checklist-view { margin: 0 0 12px; display: flex; flex-direction: column; gap: 8px; }
.cl-row { display: flex; align-items: flex-start; gap: 10px; }
.check-dot { width: 18px; height: 18px; border-radius: 50%; background: var(--vert); color: var(--sur-couleur); display: flex; align-items: center; justify-content: center; flex-shrink: 0; margin-top: 1px; }
.cl-row.ko .check-dot { background: var(--trait); }
.cl-label { font-size: 13.5px; font-weight: 700; }
.cl-detail { font-size: 12.5px; color: var(--encre-3); margin-top: 1px; white-space: pre-wrap; }
.print-detail { white-space: pre-wrap; font-size: 12.5px; margin: 2px 0 4px 0; }
.table-position { margin-bottom: 10px; }
.table-position select { width: auto; min-width: 220px; }

.checklist-group-title { font-family: var(--police-titre); font-size: 15px; font-weight: 600; color: var(--bleu); margin: 6px 0 2px; text-decoration: underline; text-underline-offset: 3px; }
.checklist-block { background: var(--fond-doux); border: 1px solid var(--trait); border-radius: 8px; padding: 12px; margin-bottom: 12px; }
.checklist-block-head { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
.checklist-block-title { flex: 1; font-weight: 600; font-size: 13.5px; }
.checklist-edit { display: flex; flex-direction: column; gap: 8px; margin-top: 4px; margin-bottom: 8px; }
.checklist-row { display: flex; align-items: center; gap: 8px; }
.checklist-status-select { width: auto; min-width: 100px; flex-shrink: 0; font-weight: 600; font-size: 12.5px; padding: 6px 8px; border-radius: 6px; }
.checklist-inputs { flex: 1; display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.checklist-inputs input, .checklist-inputs textarea { width: 100%; }
.checklist-label-input { font-weight: 600; line-height: 1.4; min-height: 46px; }

.table-editor { margin-bottom: 14px; padding: 12px; background: var(--fond-doux); border-radius: 8px; }
.assistant-choix-fournisseur { display: flex; flex-direction: column; gap: 4px; margin-bottom: 6px; }
.assistant-choix-fournisseur > span { font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: var(--encre-3); }
.assistant-choix-fournisseur select, .assistant-adresse-libre { width: 100%; box-sizing: border-box; }
.assistant-adresse-libre { margin-bottom: 6px; }
.barre-progression { margin: 12px 0 4px; padding: 12px 14px; border-radius: 14px; background: var(--fond-doux); border: 1px solid var(--trait); }
.barre-progression.collante { position: sticky; top: calc(env(safe-area-inset-top, 0px) + 12px); z-index: 6; background: var(--carte); box-shadow: 0 6px 18px rgba(0,0,0,0.25); }
@media (max-width: 780px) { .barre-progression.collante { top: calc(env(safe-area-inset-top, 0px) + 84px); } }
.barre-progression-texte { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; font-size: 14px; color: var(--encre-2); margin-bottom: 8px; }
.barre-progression-texte strong { color: var(--encre); font-size: 15px; }
.barre-progression-piste { height: 8px; border-radius: 6px; background: var(--carte); overflow: hidden; }
.barre-progression-piste span { display: block; height: 100%; border-radius: 6px; background: linear-gradient(90deg, var(--acc-1, var(--bleu)), var(--acc-2, var(--bleu))); transition: width .35s ease; }
.assistant-action-carte.en-cours { outline: 2px solid var(--acc-1, var(--bleu)); outline-offset: -2px; opacity: .85; }
.table-ordre { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; flex-wrap: wrap; }
.table-ordre-boutons { display: inline-flex; gap: 6px; }
.table-ordre-boutons .btn-ghost.small { display: inline-flex; align-items: center; gap: 4px; }
.table-ordre-boutons button:disabled { opacity: 0.35; }
.table-insert-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.table-template-select { width: auto; min-width: 220px; }
.checklist-header-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.checklist-header-row label.block { margin-bottom: 0; }
.checklist-tpl-row { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.checklist-tpl-row input { flex: 1; }
.editable-table { width: 100%; border-collapse: collapse; margin-bottom: 8px; }
.editable-table td { padding: 3px; }
.editable-table input { width: 100%; font-size: 13px; padding: 6px 8px; }
.table-row-actions { width: 30px; }
.editable-table .table-col-actions td { padding: 0 3px 2px; text-align: center; }
.editable-table .table-col-actions .icon-btn { width: 26px; height: 22px; opacity: .65; }
.editable-table .table-col-actions .icon-btn:hover { opacity: 1; color: var(--rouge, #c0392b); }
.table-col-menu { display: none; width: auto; font-size: 12.5px; padding: 5px 8px; }
.cl-colonnes { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 2px 0 10px; }
.cl-colonne { display: inline-flex; align-items: center; gap: 4px; font: inherit; font-size: 12px; font-weight: 600; padding: 3px 9px; border-radius: 999px; border: 1px solid var(--trait); background: var(--carte); color: var(--encre); cursor: pointer; }
.cl-colonne.fixe { cursor: default; opacity: .7; }
.cl-colonne.retiree { text-decoration: line-through; opacity: .55; border-style: dashed; }
.checklist-inputs.une-colonne { grid-template-columns: 1fr; }
.cl-row.sans-statut .cl-puce { width: 6px; height: 6px; border-radius: 50%; background: var(--encre-2, #555); margin: 8px 6px 0; flex-shrink: 0; }
.table-actions { display: flex; gap: 4px; }

.rte { border: 1px solid var(--trait); border-radius: 8px; overflow: hidden; background: var(--carte); }
.rte-toolbar { display: flex; align-items: center; gap: 2px; padding: 6px 8px; background: var(--fond-doux); border-bottom: 1px solid var(--trait-clair); }
.rte-toolbar button { min-width: 28px; width: 28px; height: 28px; border: none; background: var(--carte); border-radius: 5px; cursor: pointer; font-size: 13px; color: var(--encre); border: 1px solid var(--trait); }
.rte-toolbar button:hover { background: var(--bleu-clair); border-color: var(--bleu); }
.rte-toolbar button.active { border-color: var(--bleu); background: var(--bleu-clair); color: var(--bleu); box-shadow: inset 0 0 0 1px var(--bleu); }
.rte-sep { width: 1px; height: 20px; background: var(--trait); margin: 0 4px; }
.rte-content { padding: 10px 12px; font-size: 14px; line-height: 1.5; outline: none; }
.rte-toolbar button.rte-photo { width: auto; padding: 0 9px; display: inline-flex; align-items: center; gap: 5px; font-size: 12.5px; font-weight: 600; }
.rte-content img[data-photo], .rte-render img[data-photo] { display: block; max-width: 100%; max-height: 280px; width: auto; height: auto; margin: 8px 0; border-radius: 8px; border: 1px solid var(--trait); background: var(--fond-doux); }
.rte-content img[data-photo]:not([src]) { width: 160px; height: 110px; }
.rte-content:empty:before { content: attr(data-placeholder); color: var(--encre-5); }
.rte-content ul, .rte-render ul, .pdf-description ul { margin: 4px 0 4px 20px; padding: 0; }
.rte-content ul ul, .rte-render ul ul, .pdf-description ul ul { list-style-type: circle; }
.rte-content ul ul ul, .rte-render ul ul ul, .pdf-description ul ul ul { list-style-type: square; }

.field-block { display: flex; flex-direction: column; gap: 5px; }
.field-caption { font-size: 12.5px; font-weight: 600; color: var(--encre-2); }
.mb-lg { margin-bottom: 30px; }

.photo-strip { display: flex; gap: 8px; margin-top: 10px; flex-wrap: wrap; }
.photo-strip img, .photo-strip .photo-chargement, .photo-strip .photo-indisponible { width: 84px; height: 84px; object-fit: cover; border-radius: 8px; border: 1px solid var(--trait); }
.photo-chargement { display: inline-block; background: linear-gradient(90deg, var(--fond-doux), var(--trait-clair), var(--fond-doux)); background-size: 200% 100%; animation: photoCharge 1.2s linear infinite; }
.photo-indisponible { display: inline-flex; align-items: center; justify-content: center; color: var(--encre-3); background: var(--fond-doux); }
@keyframes photoCharge { from { background-position: 200% 0; } to { background-position: -200% 0; } }

.devis-note { display: flex; gap: 10px; background: var(--orange-clair); color: var(--orange-fonce); padding: 10px 12px; border-radius: 8px; font-size: 13px; margin-top: 8px; }
.devis-note svg { flex-shrink: 0; margin-top: 2px; }

.hint-inline { font-weight: 400; font-size: 12px; opacity: 0.8; }

.signatures-edit { display: flex; gap: 20px; flex-wrap: wrap; margin-top: 4px; }
.signature-block { display: flex; flex-direction: column; gap: 6px; }
.signature-label { font-size: 12.5px; font-weight: 600; color: var(--encre-2); }
.signature-canvas { border: 1.5px dashed var(--trait-fonce); border-radius: 8px; background: #FFFFFF; touch-action: none; cursor: crosshair; width: 260px; height: 100px; }

.signatures-view { display: flex; gap: 30px; margin-top: 16px; padding-top: 14px; border-top: 1px solid var(--trait-clair); flex-wrap: wrap; }
.sig-col { flex: 1; min-width: 180px; }
.sig-title { font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.3px; color: var(--encre-4); margin-bottom: 6px; }
.sig-img { max-width: 220px; max-height: 90px; border: 1px solid var(--trait); border-radius: 6px; background: #FFFFFF; }
.sig-empty { font-size: 12.5px; color: var(--encre-5); font-style: italic; }
.sig-absent { display: inline-flex; align-items: center; justify-content: center; padding: 10px 18px; border: 2px solid currentColor; border-radius: 6px; font-weight: 800; letter-spacing: .08em; font-size: 15px; color: var(--encre); }
.sig-client-bloc { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.sig-pad-absent .sig-absent { height: 120px; width: 320px; max-width: 100%; box-sizing: border-box; border-style: dashed; border-width: 2px; background: var(--fond-doux, transparent); font-size: 20px; }
.sig-absent-case { margin-top: 2px; }

.print-signatures { display: flex; gap: 40px; margin-top: 30px; }
.sig-img-print { max-width: 200px; max-height: 80px; display: block; margin-top: 4px; }

.form-card { border: 1px solid var(--bleu); background: var(--fond-doux); }
.type-toggle { display: flex; gap: 8px; margin-bottom: 18px; }
.toggle-btn { flex: 1; background: var(--carte); border: 1px solid var(--trait); padding: 9px; border-radius: 8px; font-size: 13px; cursor: pointer; font-weight: 500; }
.toggle-btn.active { background: var(--bleu); color: var(--sur-couleur); border-color: var(--bleu); }

.form-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 14px; }
.form-grid.three { grid-template-columns: 1fr 1fr 1fr; }
label { display: flex; flex-direction: column; gap: 5px; font-size: 12.5px; font-weight: 600; color: var(--encre-2); }
.block { margin-bottom: 14px; }
input, select, textarea {
  font-family: inherit; font-size: 14px; font-weight: 400; color: var(--encre);
  border: 1px solid var(--trait); border-radius: 7px; padding: 9px 10px; background: var(--carte);
}
textarea { resize: vertical; }
.description-textarea { min-height: 110px; resize: vertical; }
.description-view p { white-space: pre-wrap; margin: 4px 0 0; }
.grid-full { grid-column: 1 / -1; }
.field-col { display: flex; flex-direction: column; gap: 5px; font-size: 12.5px; font-weight: 600; color: var(--encre-2); }
.tache-notes { font-size: 12.5px; color: var(--encre-2); background: var(--fond-doux); border-radius: 6px; padding: 6px 8px; margin-top: 4px; white-space: pre-wrap; }
.telephone-lien { display: inline-flex; align-items: center; gap: 5px; font-size: 12.5px; font-weight: 500; color: var(--bleu); text-decoration: none; margin-top: 2px; }
.telephone-lien span { text-decoration: underline; text-underline-offset: 2px; }
.telephone-lien:hover { color: var(--bleu-fonce); }
.telephone-lien svg { flex-shrink: 0; }
.fiche-value.telephone-lien { font-size: 14px; }
.adresse-lien { display: inline-flex; align-items: flex-start; gap: 5px; font-size: 12.5px; font-weight: 500; color: var(--bleu); text-decoration: none; margin-top: 2px; }
.adresse-lien span { text-decoration: underline; text-underline-offset: 2px; }
.adresse-lien:hover { color: var(--bleu-fonce); }
.adresse-lien svg { flex-shrink: 0; margin-top: 1px; }
.fiche-value.adresse-lien { font-size: 14px; }
.client-select { position: relative; display: flex; flex-direction: column; }
.client-select input { width: 100%; padding-right: 34px; }
.client-select-arrow { position: absolute; right: 6px; top: 50%; transform: translateY(-50%); background: transparent; border: none; color: var(--encre-3); cursor: pointer; padding: 4px; display: flex; }
.client-select-list { position: absolute; top: calc(100% + 4px); left: 0; right: 0; z-index: 50; list-style: none; margin: 0; padding: 4px; background: var(--carte); border: 1px solid var(--trait); border-radius: 8px; box-shadow: 0 6px 20px rgba(27,39,51,0.14); max-height: 260px; overflow-y: auto; }
.client-select-list li { display: flex; flex-direction: column; gap: 1px; padding: 8px 10px; border-radius: 6px; cursor: pointer; font-weight: 400; }
.client-select-list li:hover, .client-select-list li.actif { background: var(--bleu-clair); }
.client-select-nom { font-size: 14px; font-weight: 600; color: var(--encre); }
.client-select-sub { font-size: 12px; color: var(--encre-3); }
.client-select-empty { font-size: 12.5px; color: var(--encre-4); font-style: italic; cursor: default; }
.client-select-empty:hover { background: transparent; }
.check-inline { flex-direction: row; align-items: center; gap: 8px; font-size: 13px; margin-bottom: 14px; }
.check-inline input { width: auto; }
.hint { font-size: 11.5px; font-weight: 400; color: var(--encre-4); margin-top: 2px; }

.photo-upload {
  display: flex; align-items: center; gap: 8px; justify-content: center;
  border: 1.5px dashed var(--trait-fonce); border-radius: 8px; padding: 14px; cursor: pointer;
  font-size: 13px; color: var(--encre-3); background: var(--carte); width: 100%; font-family: inherit;
}
.photo-upload:disabled { opacity: 0.6; cursor: default; }
.photo-vignette { position: relative; display: inline-block; }
.photo-vignette .icon-btn { position: absolute; top: 2px; right: 2px; background: rgba(255,255,255,0.92); border-radius: 50%; padding: 3px; }
.photo-upload:hover { border-color: var(--bleu); color: var(--bleu); }

.theme-choix { display: flex; gap: 8px; margin-top: 10px; }
.theme-option {
  font-family: inherit; font-size: 13px; font-weight: 500;
  padding: 9px 18px; border-radius: 999px; cursor: pointer;
  border: 1px solid var(--trait); background: var(--carte); color: var(--encre-3);
}
.theme-option:hover { border-color: var(--bleu); color: var(--bleu); }
.theme-option.actif { background: var(--inverse); border-color: var(--inverse); color: var(--sur-inverse); font-weight: 600; }
.notif-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-top: 4px; }
.form-actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 6px; }

.detail-line { font-size: 13.5px; color: var(--encre-2); margin-bottom: 3px; }
.empty { font-size: 13px; color: var(--encre-4); font-style: italic; }

.pdf-modal-overlay {
  position: fixed; inset: 0; background: rgba(27, 39, 51, 0.6);
  display: flex; align-items: center; justify-content: center;
  z-index: 1000; padding: 24px;
  /* Les fenêtres sont rendues à la racine de la page (hors de .app) pour
     échapper au verre dépoli des cartes : il faut donc leur redonner ici la
     police et la couleur de texte de l'application. */
  font-family: var(--police); color: var(--encre);
}
.pdf-modal-box {
  background: var(--carte); border-radius: 12px; width: 100%; max-width: 900px; height: 90vh;
  display: flex; flex-direction: column; overflow: hidden; box-shadow: 0 10px 40px rgba(0,0,0,0.25);
}
.pdf-modal-box-compact { height: auto; max-width: 460px; }
.pdf-modal-toolbar { display: flex; align-items: center; justify-content: space-between; padding: 12px 16px; border-bottom: 1px solid var(--trait); flex-shrink: 0; }
.pdf-modal-title { display: inline-flex; align-items: center; gap: 8px; font-family: var(--police-titre); font-size: 16px; font-weight: 600; color: var(--encre); }
.pdf-modal-actions { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; justify-content: flex-end; }
.pdf-nom-fichier { display: inline-flex; flex-direction: row; flex-wrap: nowrap; margin: 0; align-items: center; gap: 2px; flex: 1 1 220px; min-width: 0; max-width: 360px; border: 1px solid var(--trait); border-radius: 10px; padding: 0 10px; background: var(--carte); }
.pdf-nom-fichier input { flex: 1; margin: 0; border: none; background: transparent; padding: 7px 0; font-size: 14px; min-width: 0; width: 100%; color: var(--encre); box-shadow: none; }
.pdf-nom-fichier input:focus { outline: none; }
.pdf-nom-fichier span { flex-shrink: 0; margin: 0; font-size: 13px; color: var(--encre-5, #888); }
.pdf-modal-iframe { flex: 1; border: none; width: 100%; background: var(--fond); }
.pdf-modal-fallback { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; color: var(--encre-3); background: var(--carte); padding: 32px 28px; text-align: center; }
.pdf-modal-fallback p { font-size: 14px; max-width: 360px; margin: 0; color: var(--encre); font-weight: 600; }
.pdf-modal-hint { font-size: 12.5px !important; font-weight: 400 !important; color: var(--encre-3) !important; }
.pdf-modal-fallback-actions { display: flex; gap: 10px; margin-top: 8px; }
.confirmation-corps { padding: 18px 20px 4px; font-size: 14px; line-height: 1.55; color: var(--encre); }
.confirmation-corps p { margin: 0 0 12px; }
.confirmation-actions { display: flex; justify-content: flex-end; gap: 10px; padding: 6px 20px 20px; flex-wrap: wrap; }

.print-only { display: none; }
.print-letterhead { margin-bottom: 20px; padding-bottom: 12px; border-bottom: 2px solid var(--encre); font-size: 12.5px; color: var(--encre-2); }
.print-company-name { font-family: var(--police-titre); font-size: 20px; font-weight: 700; color: var(--encre); margin-bottom: 2px; }
.print-checklist { padding-left: 18px; }
@media print {
  /* Le papier est blanc : on repasse en valeurs claires pour l'impression,
     quel que soit le thème affiché à l'écran. */
  :root, [data-theme="sombre"] {
    --fond: #FFFFFF;
    --carte: #FFFFFF;
    --fond-doux: #F6F8F7;
    --encre: #1B2733;
    --encre-2: #4A5860;
    --encre-3: #6D7A80;
    --encre-4: #8A959A;
    --encre-5: #A2ACAF;
    --trait: #D7DEDD;
    --trait-clair: #EAEDEC;
    --trait-fonce: #C6D0D0;
    --bleu: #2F6FA3;
    --vert: #3F8F5F;
    --rouge: #C0392B;
    --orange: #D9762B;
    --jaune: #D9A62B;
    --violet: #7E57A8;
  }
  body * { visibility: hidden; }
  .print-only, .print-only * { visibility: visible; }
  .print-only { position: absolute; left: 0; top: 0; width: 100%; display: block; padding: 20px; font-family: var(--police); }
  .print-only h1 { font-family: var(--police-titre); }
}

/* ---------- Assistant IA ---------- */
.assistant { display: flex; flex-direction: column; min-height: calc(100vh - 64px); }
.assistant-head-actions { display: flex; flex-wrap: wrap; align-items: center; }
.assistant-head-actions .btn-ghost.small { margin-top: 0; }
.assistant-fil { flex: 1; display: flex; flex-direction: column; gap: 10px; padding-bottom: 12px; }
.btn-cb { display: inline-flex; align-items: center; gap: 6px; }
.pdf-modal-box:has(.encaisser-cb) { max-width: 480px; height: auto; }
.pdf-modal-box:has(.encaisser-cb) .fenetre-corps { flex: 0 0 auto; height: auto; }
.encaisser-cb { display: flex; flex-direction: column; gap: 12px; align-items: stretch; }
.segmented { display: inline-flex; gap: 4px; padding: 4px; border-radius: 12px; border: 1px solid var(--trait); flex-wrap: wrap; }
.segmented button { border: 0; background: transparent; color: var(--encre-2); padding: 8px 14px; border-radius: 9px; font: inherit; cursor: pointer; }
.segmented button.active { background: var(--bleu); color: #fff; }
.encaisser-etapes { margin: 0; padding-left: 20px; display: flex; flex-direction: column; gap: 4px; }
.encaisser-montant { display: flex; flex-direction: column; gap: 6px; font-weight: 600; }
.encaisser-montant input { font-size: 26px; font-weight: 700; text-align: center; padding: 12px; }
.encaisser-bouton { justify-content: center; font-size: 17px; padding: 14px; }
.encaisser-etat { text-align: center; font-size: 16px; padding: 12px; }
.encaisser-attente { display: flex; flex-direction: column; gap: 8px; align-items: center; }
.encaisser-montant-grand { font-size: 32px; font-weight: 800; }
.encaisser-ok { display: flex; align-items: center; justify-content: center; gap: 10px; color: var(--ok, #2fb67c); font-weight: 700; font-size: 19px; }
.assistant-attente-points { display: flex; justify-content: center; gap: 6px; }
.assistant-attente-points span { width: 9px; height: 9px; border-radius: 50%; background: var(--encre-2); animation: assistantPoint 1.2s infinite ease-in-out; }
.assistant-attente-points span:nth-child(2) { animation-delay: 0.15s; }
.assistant-attente-points span:nth-child(3) { animation-delay: 0.3s; }
.sumup-rappro { margin-top: 10px; }
.btn-lien { background: none; border: 0; padding: 0; color: var(--bleu); text-decoration: underline; cursor: pointer; font: inherit; }
.sumup-scopes { display: block; font-size: 12px; opacity: 0.7; margin-top: 4px; }
.rappro-corps { display: flex; flex-direction: column; gap: 6px; }
.rappro-corps .row-sub { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.sumup-bilan { margin: 4px 0 8px; }
.texte-alerte { color: var(--alerte, #e5484d); }
.sumup-cands { flex-wrap: wrap; justify-content: flex-end; }
.sumup-appairage { display: flex; gap: 8px; align-items: flex-end; flex-wrap: wrap; margin-top: 10px; }
.sumup-appairage label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; }
.tampon-apercu { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.tampon-apercu img { max-width: 260px; max-height: 140px; background: #fff; border-radius: 8px; padding: 6px; border: 1px solid var(--trait); }
.tampon-boutons { display: flex; gap: 6px; align-items: center; }
.signer-doc { display: flex; flex-direction: column; gap: 12px; }
.signer-reglages { display: flex; flex-wrap: wrap; gap: 12px 20px; align-items: flex-end; }
.signer-reglages label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; min-width: 200px; }
.signer-page-tete { display: flex; align-items: center; gap: 8px; font-weight: 600; font-size: 14px; margin-bottom: 6px; }
.signer-page { position: relative; container-type: inline-size; border: 1px solid var(--trait); border-radius: 6px; overflow: hidden; background: #fff; touch-action: pan-y; }
.signer-page > img:first-child { display: block; width: 100%; height: auto; user-select: none; }
.signer-tampon { position: absolute; cursor: grab; touch-action: none; user-select: none; outline: 2px dashed rgba(60, 110, 220, 0.7); outline-offset: 2px; }
.signer-tampon:active { cursor: grabbing; }
.signer-nom { position: absolute; color: #14193f; font-family: Helvetica, Arial, sans-serif; white-space: nowrap; line-height: 1; }
.signer-mail { display: flex; flex-direction: column; gap: 8px; }
.signer-mail h4 { margin: 4px 0 0; }
.signer-mail label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; }
.signer-boutons { display: flex; justify-content: flex-end; gap: 8px; flex-wrap: wrap; position: sticky; bottom: 0; padding: 8px 0; background: var(--carte, var(--fond)); }
.assistant-bonjour-tete { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; }
.assistant-bonjour { margin: 0; font-size: 19px; }
.assistant-bonjour-sous { color: var(--encre-2); font-size: 14.5px; margin-top: 2px; }
.assistant-avatar { flex: 0 0 auto; width: 30px; height: 30px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; color: #fff;
  background: linear-gradient(135deg, var(--acc-1, var(--bleu)), var(--acc-2, var(--bleu))); box-shadow: 0 2px 8px var(--acc-ombre, rgba(0, 0, 0, 0.25)); align-self: flex-end; }
.assistant-avatar.avatar-grand { width: 48px; height: 48px; align-self: center; box-shadow: 0 0 0 5px var(--acc-doux, rgba(120, 170, 255, 0.12)), 0 4px 14px var(--acc-ombre, rgba(0, 0, 0, 0.3)); }
.assistant-avatar-vide { flex: 0 0 30px; }
.assistant-ligne { display: flex; gap: 8px; max-width: 88%; animation: assistantArrivee 0.25s ease-out; }
.ligne-assistant { align-self: flex-start; }
.ligne-moi { align-self: flex-end; }
.assistant-ligne-corps { display: flex; flex-direction: column; min-width: 0; }
.ligne-moi .assistant-ligne-corps { align-items: flex-end; }
.assistant-ligne .assistant-bulle { max-width: 100%; align-self: auto; }
.ligne-assistant .assistant-avatar { margin-bottom: 18px; }
.assistant-heure { font-size: 11px; color: var(--encre-4, var(--encre-2)); margin: 3px 6px 0; }
.assistant-suggestion { display: inline-flex; align-items: center; gap: 7px; }
@keyframes assistantArrivee { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
.assistant-reprise { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 10px 12px; border: 1px dashed var(--trait); border-radius: 12px; font-size: 14px; color: var(--encre-2); }
.assistant-reprise span { flex: 1; min-width: 180px; }
.assistant-accueil p { margin: 0 0 14px; color: var(--encre-2); font-size: 14px; line-height: 1.5; }
.assistant-suggestions { display: flex; flex-wrap: wrap; gap: 8px; }
.assistant-suggestion { background: var(--acc-doux, var(--fond-doux)); color: var(--acc-texte, var(--encre)); border: 1px solid var(--acc-mi, var(--verre-bord)); border-radius: 18px; padding: 9px 15px; font-size: 14px; font-weight: 600; cursor: pointer; text-align: left; }
.assistant-suggestion:hover, .assistant-suggestion:active { filter: brightness(1.12); }
.assistant-bulle { max-width: 82%; padding: 11px 14px; border-radius: 14px; font-size: 14.5px; line-height: 1.5; white-space: pre-wrap; word-wrap: break-word; }
.bulle-moi { align-self: flex-end; background: var(--bleu); color: #fff; border-bottom-right-radius: 4px; }
.assistant-bulle.bulle-auto { padding: 4px 12px; font-size: 12.5px; font-style: italic; opacity: 0.7; background: transparent; border: 1px dashed var(--trait); color: var(--encre-2); }
.bulle-puce { display: block; padding-left: 14px; text-indent: -10px; }
.bulle-assistant { align-self: flex-start; background: var(--carte); color: var(--encre); border: 1px solid var(--trait); border-bottom-left-radius: 4px; }
.bulle-erreur { background: var(--rouge-clair); color: var(--rouge-fonce); border-color: var(--rouge-clair-2); }
.tache-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
.btn-action { display: inline-flex; align-items: center; gap: 6px; min-height: 38px; padding: 7px 12px; border-radius: 8px; border: 1px solid var(--trait); background: var(--carte); color: var(--encre-2); font: inherit; font-size: 14px; font-weight: 600; cursor: pointer; }
.btn-action:hover { background: var(--survol); }
.btn-action.principal { border-color: var(--bleu); color: var(--bleu); }
.btn-action.principal:hover { background: var(--bleu-clair); }
.btn-action.modifier { min-height: 34px; padding: 5px 12px; font-size: 13.5px; border-color: var(--violet); color: var(--violet); flex-shrink: 0; }
.btn-action.modifier:hover { background: var(--violet-clair); }
.groupe-modifier { display: inline-flex; align-items: center; gap: 8px; flex-shrink: 0; }
.btn-dupliquer { min-height: 34px; padding: 5px 10px; color: var(--acc-texte, var(--bleu)); }
.bandeau-copie svg { flex-shrink: 0; }
.bandeau-maj { position: fixed; left: 50%; transform: translateX(-50%); top: calc(env(safe-area-inset-top, 0px) + 10px); z-index: 2000; display: flex; align-items: center; gap: 12px; max-width: calc(100vw - 24px); padding: 10px 12px 10px 16px; border-radius: 14px; background: var(--carte, #1B2733); color: var(--encre, #fff); border: 1px solid var(--verre-bord, rgba(255,255,255,0.15)); box-shadow: 0 8px 24px rgba(0,0,0,0.35); font-size: 14.5px; }
.bandeau-maj button { flex-shrink: 0; white-space: nowrap; }
.bandeau-envois { top: auto; bottom: calc(env(safe-area-inset-bottom, 0px) + 90px); width: max-content; border-left: 4px solid var(--orange, #E8873A); font-size: 13.5px; }
.bandeau-envois > svg { flex-shrink: 0; color: var(--orange, #E8873A); }
.bandeau-envois.refus { border-left-color: var(--rouge, #E05A5A); }
.bandeau-envois.refus > svg { color: var(--rouge, #E05A5A); }
.bandeau-envois-detail { display: block; font-size: 12.5px; color: var(--encre-3); margin-top: 2px; }
.bandeau-copie { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; padding: 9px 12px; border-radius: 10px; background: var(--acc-doux, var(--fond-doux)); color: var(--encre-2); font-size: 13.5px; line-height: 1.4; }
.micro-flottant-astuce { margin-top: 4px; font-size: 11.5px; opacity: 0.7; }
.incidents { list-style: none; margin: 10px 0; padding: 0; display: flex; flex-direction: column; gap: 8px; font-size: 13px; }
.incidents li { border: 1px solid var(--trait); border-radius: 8px; padding: 8px 10px; word-break: break-word; }
.incident-detail { margin-top: 4px; font-size: 11.5px; color: var(--encre-4); font-family: ui-monospace, monospace; }
.carte-debrief { display: flex; flex-direction: column; gap: 10px; }
.carte-debrief-tete { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.carte-debrief-titre { display: inline-flex; align-items: center; gap: 8px; background: none; border: none; padding: 0; color: var(--encre); font: inherit; font-size: 15px; cursor: pointer; text-align: left; }
.carte-debrief-titre > span { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.carte-debrief-boutons { display: inline-flex; gap: 6px; flex-wrap: wrap; }
.carte-debrief-texte { margin: 0; white-space: pre-wrap; line-height: 1.55; font-size: 14.5px; color: var(--encre); }
.carte-debrief-actions { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.debrief-action { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; padding: 10px 12px; border: 1px solid var(--trait); border-radius: 8px; font-size: 13.5px; }
.debrief-action-texte { flex: 1 1 240px; min-width: 0; word-break: break-word; }
.debrief-action-boutons, .debrief-action > .pill { margin-left: auto; }
.debrief-action-boutons { display: inline-flex; gap: 6px; }
.debrief-action.statut-fait, .debrief-action.statut-ignore { opacity: 0.7; }
.ancre-formulaire { scroll-margin-top: 12px; }
.notif-heures { display: grid; grid-template-columns: minmax(0,1fr) minmax(0,1fr); gap: 12px; margin: 12px 0 4px; }
.notif-heures .grid-full { grid-column: 1 / -1; }
.notif-heures label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--encre-2); min-width: 0; }
.notif-heures select { width: 100%; min-width: 0; }
.notif-heures label.check-inline { flex-direction: row; align-items: flex-start; gap: 8px; margin: 4px 0 0; }
.notif-heures label.check-inline input { margin-top: 2px; flex-shrink: 0; }
@media (max-width: 480px) { .notif-heures { grid-template-columns: minmax(0,1fr); } }
.regles-liste { display: flex; flex-direction: column; gap: 12px; margin: 12px 0; }
.regle { border: 1px solid var(--trait); border-radius: 10px; padding: 14px; display: flex; flex-direction: column; gap: 10px; background: var(--fond-doux); }
.regle label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--encre-2); }
.regle-options { display: grid; grid-template-columns: minmax(0,1fr) minmax(0,1fr); gap: 10px; }
.regle label, .regle .field-col { min-width: 0; }
.regle input, .regle select { width: 100%; min-width: 0; max-width: 100%; box-sizing: border-box; text-overflow: ellipsis; }
.regle-dossier { display: flex; align-items: center; gap: 8px; width: 100%; text-align: left; padding: 10px 12px; border-radius: 8px; border: 1px solid var(--trait); background: var(--carte); color: var(--encre); font: inherit; font-size: 13.5px; cursor: pointer; word-break: break-word; }
.regle-dossier svg { color: var(--bleu); flex-shrink: 0; }
.regle-dossier.vide { color: var(--encre-4); border-style: dashed; }
.regle-dossier:disabled { cursor: default; opacity: 0.6; }
.regle-actions { display: flex; justify-content: flex-end; }
.regle-actions .btn-ghost.small { margin: 0; }
.explorateur { height: auto; max-height: 85vh; max-width: 560px; }
.explorateur-chemin { display: flex; flex-direction: row; flex-wrap: wrap; justify-content: flex-start; align-items: center; gap: 2px; padding: 10px 14px; border-bottom: 1px solid var(--trait-clair); color: var(--encre-4); }
.explorateur-segment { background: none; border: none; padding: 4px 6px; border-radius: 6px; color: var(--bleu); font: inherit; font-size: 13.5px; cursor: pointer; }
.explorateur-segment:hover { background: var(--bleu-clair); }
.explorateur-liste { flex: 1; overflow-y: auto; padding: 6px 8px; min-height: 200px; }
.explorateur-dossier { display: flex; align-items: center; gap: 10px; width: 100%; padding: 11px 10px; border: none; background: none; border-radius: 8px; color: var(--encre); font: inherit; font-size: 14.5px; text-align: left; cursor: pointer; }
.explorateur-dossier:hover { background: var(--survol); }
.explorateur-dossier > svg:first-child { color: var(--jaune); flex-shrink: 0; }
.explorateur-dossier span { flex: 1; word-break: break-word; }
.explorateur-dossier > svg:last-child { color: var(--encre-5); }
.explorateur-pied { border-top: 1px solid var(--trait); padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; }
.explorateur-choix { font-size: 12.5px; color: var(--encre-3); word-break: break-word; }
.explorateur-boutons { display: flex; justify-content: flex-end; gap: 8px; }
@media (max-width: 780px) { .regle-options { grid-template-columns: minmax(0,1fr); } .pdf-modal-overlay { padding: 12px; } }
.pill-onedrive { background: var(--bleu-clair); color: var(--bleu-fonce); }
.onedrive-dossier { margin-top: 12px; line-height: 1.6; }
.onedrive-dossier svg { color: var(--vert); vertical-align: -2px; margin-right: 4px; }
.onedrive-dossier strong { color: var(--encre-2); word-break: break-word; }
.onedrive-chemin { margin-top: 12px; }
.onedrive-chemin-ligne { display: flex; gap: 8px; margin-top: 8px; flex-wrap: wrap; }
.onedrive-chemin-ligne input { flex: 1; min-width: 220px; }
.assistant-action-apercu { margin-top: 8px; padding: 10px 12px; background: var(--carte); border: 1px solid var(--trait); border-radius: 8px; font-size: 13.5px; line-height: 1.5; color: var(--encre-2); white-space: pre-wrap; max-height: 240px; overflow-y: auto; }
.fournisseur-infos { min-width: 0; flex: 1; }
.fournisseur-contact { font-weight: 400; color: var(--encre-3); }
.fournisseur-liens { display: flex; flex-wrap: wrap; gap: 6px 14px; margin-top: 6px; }
.fournisseur-notes { margin-top: 4px; font-style: italic; }
.fournisseur-actions { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
.fournisseur-actions .btn-ghost.small { margin: 0; }
.bulle-appeler { display: flex; align-items: center; gap: 8px; margin-top: 10px; padding: 10px 14px; border-radius: 10px; background: var(--vert); color: #fff; font-weight: 600; font-size: 15px; text-decoration: none; width: fit-content; max-width: 100%; }
.bulle-appeler span { font-weight: 400; opacity: 0.9; font-size: 13.5px; }
.bulle-appeler:active { background: var(--vert-fonce); }
.bulle-ecouter { display: flex; align-items: center; gap: 5px; margin-top: 8px; padding: 4px 10px; border-radius: 14px; border: 1px solid var(--trait); background: var(--fond-doux); color: var(--encre-3); font-size: 12px; cursor: pointer; }
.bulle-ecouter:hover { color: var(--bleu); border-color: var(--bleu-clair-2); }
.bulle-icone { display: inline-flex; vertical-align: -2px; margin-right: 6px; }
.assistant-attente { display: inline-flex; gap: 5px; padding: 14px 16px; }
.assistant-attente span { width: 7px; height: 7px; border-radius: 50%; background: var(--encre-4); animation: assistantPoint 1.2s infinite ease-in-out; }
.assistant-attente span:nth-child(2) { animation-delay: 0.15s; }
.assistant-attente span:nth-child(3) { animation-delay: 0.3s; }
@keyframes assistantPoint { 0%, 80%, 100% { opacity: 0.3; transform: translateY(0); } 40% { opacity: 1; transform: translateY(-3px); } }
.assistant-actions { margin-bottom: 0; border-color: var(--vert); background: var(--vert-clair); padding: 14px 16px; }
.assistant-actions-titre { font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; color: var(--vert-fonce); margin-bottom: 6px; }
.btn-small.btn-supprime { background: var(--rouge); color: #fff; border: none; }
.assistant-action { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px 0; border-top: 1px solid var(--trait-clair); }
.assistant-action:first-of-type { border-top: none; }
.assistant-action-texte { font-size: 14px; color: var(--encre); }
.assistant-action-boutons { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
.assistant-action-boutons .btn-ghost.small { margin: 0; background: var(--carte); }
.assistant-action-boutons .btn-small { display: inline-flex; align-items: center; gap: 4px; }
.assistant-tout-valider { margin-top: 8px; width: 100%; justify-content: center; }
/* Propositions à valider : une carte par proposition, comme le reste de l'appli. */
.assistant-actions-liste { display: flex; flex-direction: column; gap: 12px; margin-top: 4px; }
.assistant-actions-liste .assistant-actions-titre { margin: 4px 4px 0; color: var(--acc-texte, var(--vert-fonce)); }
.assistant-actions-liste .card.assistant-action-carte { margin: 0; padding: 16px 18px; display: flex; flex-direction: column; gap: 8px; }
.assistant-action-carte.danger { border-color: rgba(229,83,75,0.45); }
.assistant-action-tete { display: flex; align-items: center; justify-content: space-between; }
.assistant-action-type { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px; font-size: 12.5px; font-weight: 600; background: var(--acc-doux, var(--fond-doux)); color: var(--acc-texte, var(--encre)); }
.assistant-action-carte.danger .assistant-action-type { background: rgba(229,83,75,0.15); color: var(--rouge); }
.assistant-action-titre { font-size: 16px; font-weight: 700; color: var(--encre); line-height: 1.35; overflow-wrap: anywhere; }
.assistant-action-sous { font-size: 14px; color: var(--encre-3); margin-top: 2px; }
.assistant-action-pj { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.assistant-pj { display: inline-flex; align-items: center; gap: 5px; max-width: 100%; padding: 5px 10px; border-radius: 10px; font-size: 12.5px; background: var(--fond-doux); border: 1px solid var(--verre-bord, var(--trait)); color: var(--encre-2); overflow-wrap: anywhere; }
.assistant-actions-liste .assistant-action-apercu { margin: 2px 0 0; padding: 0 0 0 12px; background: none; border: none; border-left: 3px solid var(--acc-mi, var(--trait)); border-radius: 0; font-size: 14px; line-height: 1.55; color: var(--encre-2); white-space: pre-wrap; max-height: none; overflow: visible; }
.assistant-actions-liste .assistant-action-apercu.replie { max-height: 9.5em; overflow: hidden; -webkit-mask-image: linear-gradient(#000 65%, transparent); mask-image: linear-gradient(#000 65%, transparent); }
.assistant-action-voir { align-self: flex-start; background: none; border: none; padding: 2px 0; color: var(--acc-texte, var(--bleu)); font: inherit; font-size: 13.5px; font-weight: 600; cursor: pointer; }
.assistant-actions-liste .assistant-action-boutons { justify-content: flex-end; margin-top: 4px; }
.assistant-actions-liste .assistant-action-boutons button { min-height: 40px; padding: 8px 16px; border-radius: 12px; font-size: 14.5px; }
.assistant-saisie { position: sticky; bottom: 0; background: var(--fond); padding: 10px 0 calc(12px + env(safe-area-inset-bottom)); border-top: 1px solid var(--trait-clair); }
.assistant-info-micro { margin: 0 0 6px; color: var(--orange-fonce); }
.assistant-saisie-ligne { display: flex; align-items: flex-end; gap: 8px; }
.assistant-saisie-ligne textarea { flex: 1; resize: none; min-height: 46px; max-height: 140px; padding: 12px 14px; border-radius: 12px; border: 1px solid var(--trait); background: var(--carte); color: var(--encre); font: inherit; font-size: 15px; }
.assistant-micro, .assistant-envoyer { width: 46px; height: 46px; flex-shrink: 0; border-radius: 50%; border: none; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; }
.assistant-micro { background: var(--bleu); color: #fff; }
.assistant-micro.en-ecoute { background: var(--rouge); animation: assistantPulse 1.4s infinite; }
@keyframes assistantPulse { 0% { box-shadow: 0 0 0 0 rgba(192, 57, 43, 0.45); } 70% { box-shadow: 0 0 0 12px rgba(192, 57, 43, 0); } 100% { box-shadow: 0 0 0 0 rgba(192, 57, 43, 0); } }
.assistant-envoyer { background: var(--carte); color: var(--bleu); border: 1px solid var(--trait); }
.assistant-micro:disabled, .assistant-envoyer:disabled { opacity: 0.45; cursor: default; }
@media (max-width: 780px) { .app .main { padding-bottom: 100px; } }
/* Mode vocal de l'assistant */
.vocal { display: flex; flex-direction: column; gap: 18px; }
.vocal-zone { display: flex; flex-direction: column; align-items: center; text-align: center; padding: 28px 12px 8px; min-height: 52vh; justify-content: center; }
.vocal-etat { font-family: var(--police-titre); font-size: 26px; font-weight: 600; color: var(--encre); letter-spacing: 0.2px; }
.vocal-etat-ecoute { color: var(--rouge); }
.vocal-etat-attente { color: var(--orange-fonce); }
.vocal-texte { min-height: 48px; max-width: 520px; margin: 8px 0 26px; font-size: 15px; line-height: 1.45; color: var(--encre-3); font-style: italic; }
.vocal-bouton { position: relative; width: 148px; height: 148px; border-radius: 50%; border: none; background: var(--bleu); color: #fff; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; box-shadow: 0 10px 30px rgba(47, 111, 163, 0.35); transition: background 0.2s, transform 0.15s; -webkit-tap-highlight-color: transparent; }
.vocal-bouton:active { transform: scale(0.96); }
.vocal-bouton:disabled { cursor: default; }
.vocal-bouton svg { position: relative; z-index: 1; }
.vocal-onde { position: absolute; inset: 0; border-radius: 50%; pointer-events: none; }
.vocal-bouton-ecoute { background: var(--rouge); box-shadow: 0 10px 30px rgba(192, 57, 43, 0.35); }
.vocal-bouton-ecoute .vocal-onde { animation: vocalEcoute 1.4s infinite; }
@keyframes vocalEcoute { 0% { box-shadow: 0 0 0 0 rgba(192, 57, 43, 0.5); } 70% { box-shadow: 0 0 0 28px rgba(192, 57, 43, 0); } 100% { box-shadow: 0 0 0 0 rgba(192, 57, 43, 0); } }
.vocal-bouton-reflexion { background: var(--bleu-fonce); }
.vocal-bouton-reflexion .vocal-onde { inset: -10px; border: 4px solid transparent; border-top-color: var(--bleu); border-right-color: var(--bleu-clair-2); animation: vocalTourne 1s linear infinite; }
@keyframes vocalTourne { to { transform: rotate(360deg); } }
.vocal-bouton-parole .vocal-onde { animation: vocalParole 1.1s ease-in-out infinite; }
@keyframes vocalParole { 0%, 100% { box-shadow: 0 0 0 6px rgba(47, 111, 163, 0.25), 0 0 0 14px rgba(47, 111, 163, 0.12); } 50% { box-shadow: 0 0 0 12px rgba(47, 111, 163, 0.3), 0 0 0 26px rgba(47, 111, 163, 0.1); } }
.vocal-bouton-attente { background: var(--orange); box-shadow: 0 10px 30px rgba(217, 118, 43, 0.35); }
.vocal-bouton-attente .vocal-onde { animation: vocalAttente 1.6s infinite; }
@keyframes vocalAttente { 0%, 100% { box-shadow: 0 0 0 0 rgba(217, 118, 43, 0.5); } 50% { box-shadow: 0 0 0 18px rgba(217, 118, 43, 0); } }
.vocal-sous-bouton { margin-top: 26px; min-height: 24px; }
.vocal-lien { background: none; border: none; color: var(--bleu); font-size: 14px; cursor: pointer; padding: 6px 10px; text-decoration: underline; text-underline-offset: 3px; }
.vocal-info { margin-top: 12px; font-size: 13px; color: var(--orange-fonce); }
.vocal-erreur { margin-top: 14px; max-width: 520px; display: flex; gap: 6px; align-items: flex-start; text-align: left; background: var(--rouge-clair); color: var(--rouge-fonce); border: 1px solid var(--rouge-clair-2); border-radius: 10px; padding: 10px 12px; font-size: 13.5px; line-height: 1.45; }
.vocal-erreur svg { flex-shrink: 0; margin-top: 2px; }
.vocal-reponse-ecrite { margin-top: 16px; max-width: 520px; background: var(--carte); border: 1px solid var(--trait); border-radius: 12px; padding: 12px 14px; font-size: 14.5px; line-height: 1.5; text-align: left; white-space: pre-wrap; }
@media (prefers-reduced-motion: reduce) { .vocal-onde { animation: none !important; } }
.micro-flottant { position: fixed; right: 18px; bottom: calc(18px + env(safe-area-inset-bottom)); z-index: 55; -webkit-transform: translateZ(0); transform: translateZ(0); font-family: var(--police); display: flex; flex-direction: column; align-items: flex-end; gap: 10px; pointer-events: none; }
.micro-flottant-btn { pointer-events: auto; width: 60px; height: 60px; border-radius: 50%; border: none; background: var(--bleu); color: #fff; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; box-shadow: 0 6px 18px rgba(27, 39, 51, 0.28); }
.micro-flottant-btn:hover { background: var(--bleu-fonce); }
.micro-flottant-btn.en-ecoute { background: var(--rouge); animation: assistantPulse 1.4s infinite; }
.micro-flottant-bulle { pointer-events: auto; max-width: min(300px, calc(100vw - 36px)); background: var(--carte); color: var(--encre); border: 1px solid var(--trait); border-radius: 14px; border-bottom-right-radius: 4px; padding: 10px 14px; font-size: 14px; line-height: 1.45; box-shadow: 0 6px 18px rgba(27, 39, 51, 0.16); }
@media (max-width: 780px) {
  .assistant { min-height: calc(100vh - 120px); }
  .assistant-bulle { max-width: 90%; }
  .assistant-action { flex-direction: column; align-items: stretch; }
  .assistant-action-boutons { justify-content: flex-end; }
  .assistant-head-actions { width: 100%; justify-content: space-between; }
}

@media (max-width: 860px) {
  .grid-2 { grid-template-columns: 1fr; }
  .form-grid, .form-grid.three { grid-template-columns: 1fr; }
  .checklist-inputs { grid-template-columns: 1fr; }
  .gauges { flex-direction: column; }
}

.mobile-nav-overlay {
  position: fixed; inset: 0; background: rgba(15, 22, 28, 0.55);
  z-index: 60;
}

@media (max-width: 780px) {
  .row-delete-hover { opacity: 1; }
  /* La barre du haut étant fixe sur mobile, on laisse la place nécessaire
     au-dessus de la carte que l'on fait remonter. */
  .report-card, .fiche-ancre, .ancre-formulaire { scroll-margin-top: calc(70px + env(safe-area-inset-top, 0px)); }
  /* Sur téléphone, le calendrier occupe toute la largeur : les cases restent
     assez grandes pour être visées au doigt. */
  .mini-calendar { max-width: 100%; }

  /* Checklists : sur un écran étroit, l'intitulé et le détail prennent toute
     la largeur, sous la ligne « Fait / Non fait », pour rester lisibles. */
  .checklist-row { flex-wrap: wrap; align-items: center; }
  .checklist-status-select { order: 1; }
  .checklist-row > .icon-btn { order: 2; margin-left: auto; }
  .checklist-inputs { order: 3; flex-basis: 100%; width: 100%; }
  .checklist-label-input { min-height: 62px; }

  /* Tableaux : en saisie, chaque cellule passe sur toute la largeur de l'écran
     (une ligne du tableau = un petit bloc), au lieu de colonnes écrasées. */
  .editable-table, .editable-table tbody, .editable-table tr, .editable-table td { display: block; width: 100%; }
  .editable-table { overflow: visible; }
  .editable-table tr { background: var(--carte); border: 1px solid var(--trait); border-radius: 8px; padding: 6px; margin-bottom: 8px; }
  .editable-table td { padding: 3px; }
  .editable-table .table-row-actions { width: 100%; text-align: right; }
  .editable-table .table-col-actions { display: none; }
  .table-col-menu { display: inline-block; }

  /* À l'affichage du rapport, le texte des tableaux revient à la ligne au lieu
     d'obliger à faire défiler horizontalement. */
  .mini-table-block .mini-table { display: table; width: 100%; table-layout: fixed; overflow: visible; }
  .mini-table-block .mini-table td { word-break: break-word; white-space: normal; }
  .mobile-topbar {
    display: flex; align-items: center; gap: 12px;
    position: sticky; top: 0; z-index: 30;
    background: var(--nav); color: var(--nav-encre-clair);
    /* Marges de sécurité : sur iPhone (encoche / Dynamic Island) et en mode
       application installée, la barre de statut recouvre sinon le bouton menu. */
    padding: calc(12px + env(safe-area-inset-top, 0px)) calc(16px + env(safe-area-inset-right, 0px)) 12px calc(16px + env(safe-area-inset-left, 0px));
  }
  .mobile-topbar .brand { padding: 0; gap: 8px; }
  .mobile-topbar .brand-mark { width: 30px; height: 30px; font-size: 13px; }
  .mobile-topbar .brand-name { font-size: 15px; }

  .app { flex-direction: column; min-height: 100vh; }

  .sidebar {
    position: fixed; top: 0; left: 0; bottom: 0; z-index: 70;
    width: 78vw; max-width: 300px;
    transform: translateX(-100%);
    transition: transform 0.22s ease;
    box-shadow: 2px 0 18px rgba(0,0,0,0.25);
    padding-top: calc(20px + env(safe-area-inset-top, 0px));
    padding-bottom: calc(20px + env(safe-area-inset-bottom, 0px));
    padding-left: calc(14px + env(safe-area-inset-left, 0px));
    overflow-y: auto;
  }
  .sidebar.open { transform: translateX(0); }
  .sidebar .mobile-close-btn { display: flex; }
  .sidebar .brand { position: relative; }

  .main {
    max-width: 100%;
    padding: 18px calc(14px + env(safe-area-inset-right, 0px)) calc(90px + env(safe-area-inset-bottom, 0px)) calc(14px + env(safe-area-inset-left, 0px));
  }

  .page-head { flex-direction: column; align-items: flex-start; gap: 12px; }
  .page-head.row-between .btn-primary { width: 100%; justify-content: center; }

  .card { padding: 16px; }

  .row { flex-wrap: wrap; row-gap: 8px; }
  .row-actions, .report-card-actions, .client-detail-actions { flex-wrap: wrap; }

  table { display: block; overflow-x: auto; -webkit-overflow-scrolling: touch; }

  .form-actions { flex-direction: column-reverse; }
  .form-actions button { width: 100%; justify-content: center; }

  .mini-calendar { max-width: 100%; }

  input, select, textarea, button { font-size: 16px; }
}

@media (min-width: 781px) {
  .mobile-close-btn { display: none; }
}

/* ===========================================================================
   Style « Signature » : dégradés doux, cartes en verre dépoli, coins arrondis.
   Deux thèmes (clair / sombre) × trois couleurs d'accent (violet, bleu, vert),
   posées sur <html data-theme="…" data-accent="…">. Ce bloc vient en dernier :
   il redéfinit les variables et habille les éléments communs.
=========================================================================== */
:root {
  --police: 'Plus Jakarta Sans', -apple-system, 'Segoe UI', sans-serif;
  --police-titre: 'Plus Jakarta Sans', -apple-system, 'Segoe UI', sans-serif;
  --fond: #F6F7FB;
  --carte: #FFFFFF;
  --fond-doux: #F1F3F9;
  --survol: #ECEFF7;
  --encre: #131A33;
  --encre-2: #3F4766;
  --encre-3: #5D6585;
  --encre-4: #858BA6;
  --encre-5: #A3A9BF;
  --trait: #E1E5EF;
  --trait-clair: #ECEFF6;
  --trait-fonce: #CBD1E1;
  --verre: rgba(255,255,255,0.78);
  --verre-bord: rgba(255,255,255,0.95);
  --verre-fort: rgba(255,255,255,0.88);
  --nav: rgba(255,255,255,0.78);
  --nav-encre: #5D6585;
  --nav-encre-clair: #131A33;
  --nav-survol: rgba(19,26,51,0.06);
  --inverse: #131A33;
  --sur-inverse: #FFFFFF;
  --peche: #FFE0CC;
  --orange-1: #F2994A;
  --orange-2: #E5603A;
  --ombre-carte: 0 8px 22px rgba(40,52,110,0.08);
  --ombre-forte: 0 14px 30px rgba(40,52,110,0.14);
}
[data-theme="sombre"] {
  --fond: #0C1022;
  --carte: #171D35;
  --fond-doux: #1B2140;
  --survol: #232A4A;
  --encre: #F1F3FF;
  --encre-2: #C9CFEA;
  --encre-3: #A8AFCF;
  --encre-4: #7F86A6;
  --encre-5: #6E7596;
  --trait: rgba(255,255,255,0.12);
  --trait-clair: rgba(255,255,255,0.07);
  --trait-fonce: rgba(255,255,255,0.22);
  --verre: rgba(255,255,255,0.065);
  --verre-bord: rgba(255,255,255,0.12);
  --verre-fort: rgba(22,28,54,0.82);
  --nav: rgba(16,21,44,0.78);
  --nav-encre: #A8AFCF;
  --nav-encre-clair: #F1F3FF;
  --nav-survol: rgba(255,255,255,0.07);
  --inverse: #F1F3FF;
  --sur-inverse: #0C1022;
  --peche: rgba(240,130,70,0.28);
  --orange-1: #FFC08A;
  --orange-2: #FF8F6B;
  --ombre-carte: 0 10px 26px rgba(0,0,0,0.30);
  --ombre-forte: 0 14px 30px rgba(0,0,0,0.45);
}

/* Couleurs d'accent : dégradé principal (acc-1 → acc-mi → acc-2), texte, fond doux, halo. */
:root, [data-accent="violet"] {
  --acc-1: #2F62DB; --acc-mi: #5A55DF; --acc-2: #8B5CF6;
  --acc-texte: #3557D6; --acc-doux: #ECEBFF; --acc-doux-2: #DEDCFF;
  --acc-ombre: rgba(80,90,220,0.35); --acc-halo-1: #CFDDFF; --acc-halo-2: #ECE1FF;
  --acc-chiffre-1: #2F62DB; --acc-chiffre-2: #8B5CF6; --acc-icone-2: #7A5CE8;
}
[data-accent="bleu"] {
  --acc-1: #1A47C8; --acc-mi: #2470E0; --acc-2: #1FA8E4;
  --acc-texte: #1D4ED8; --acc-doux: #E3EFFF; --acc-doux-2: #D2E5FF;
  --acc-ombre: rgba(30,110,220,0.35); --acc-halo-1: #CFE0FF; --acc-halo-2: #D6F0FF;
  --acc-chiffre-1: #1E5BD8; --acc-chiffre-2: #1FA8E4; --acc-icone-2: #1590D0;
}
[data-accent="vert"] {
  --acc-1: #2457C5; --acc-mi: #1A86B0; --acc-2: #10A07A;
  --acc-texte: #0F7A5F; --acc-doux: #E0F5EC; --acc-doux-2: #CDEEDF;
  --acc-ombre: rgba(20,130,120,0.35); --acc-halo-1: #CFE0FF; --acc-halo-2: #D5F5E8;
  --acc-chiffre-1: #2457C5; --acc-chiffre-2: #10A07A; --acc-icone-2: #0F8F6C;
}
[data-theme="sombre"], [data-theme="sombre"][data-accent="violet"] {
  --acc-texte: #A9BCFF; --acc-doux: rgba(139,92,246,0.18); --acc-doux-2: rgba(139,92,246,0.28);
  --acc-ombre: rgba(80,90,220,0.50); --acc-halo-1: rgba(70,100,240,0.50); --acc-halo-2: rgba(139,92,246,0.32);
  --acc-chiffre-1: #8FB2FF; --acc-chiffre-2: #B79CFF; --acc-icone-2: #B79CFF;
}
[data-theme="sombre"][data-accent="bleu"] {
  --fond: #0A1222;
  --acc-texte: #9CC4FF; --acc-doux: rgba(31,168,228,0.18); --acc-doux-2: rgba(31,168,228,0.28);
  --acc-ombre: rgba(30,110,220,0.50); --acc-halo-1: rgba(40,110,240,0.50); --acc-halo-2: rgba(30,170,230,0.30);
  --acc-chiffre-1: #8FB2FF; --acc-chiffre-2: #6FD0F5; --acc-icone-2: #6FD0F5;
}
[data-theme="sombre"][data-accent="vert"] {
  --fond: #08151C;
  --acc-texte: #7EE6C2; --acc-doux: rgba(16,160,122,0.20); --acc-doux-2: rgba(16,160,122,0.30);
  --acc-ombre: rgba(16,160,122,0.45); --acc-halo-1: rgba(50,100,230,0.45); --acc-halo-2: rgba(23,176,135,0.32);
  --acc-chiffre-1: #8FB2FF; --acc-chiffre-2: #5EE0B4; --acc-icone-2: #5EE0B4;
}
/* L'ancien « bleu » de l'appli suit désormais la couleur d'accent. */
:root, [data-theme="sombre"] {
  --bleu: var(--acc-texte);
  --bleu-fonce: var(--acc-1);
  --bleu-clair: var(--acc-doux);
  --bleu-clair-2: var(--acc-doux-2);
}

/* Fond : halos de couleur fixes derrière le contenu. */
html { background: var(--fond); }
body { background: transparent; }
@media print { .fond-degrade, .micro-flottant { display: none !important; } }
.app { background: transparent; font-family: var(--police); }
.fond-degrade {
  position: fixed; inset: 0; z-index: -1; pointer-events: none;
  -webkit-transform: translateZ(0); transform: translateZ(0);
  background:
    radial-gradient(circle at 0% 0%, var(--acc-halo-1) 0%, transparent 42%),
    radial-gradient(circle at 100% 22%, var(--peche) 0%, transparent 38%),
    radial-gradient(circle at 18% 82%, var(--acc-halo-2) 0%, transparent 42%);
}

/* Cartes en verre dépoli. */
.card {
  background: var(--verre); border: 1px solid var(--verre-bord); border-radius: 20px;
  box-shadow: var(--ombre-carte);
  -webkit-backdrop-filter: blur(16px); backdrop-filter: blur(16px);
}
.card h3 { font-weight: 700; font-size: 16.5px; letter-spacing: -0.1px; }
.page-head h1 { font-weight: 800; font-size: 28px; letter-spacing: -0.4px; }
.machine-editor-card, .modele-repliable { background: var(--fond-doux); border-color: var(--trait-clair); }

/* Boutons : dégradé de l'accent pour l'action principale. */
.btn-primary {
  background: linear-gradient(135deg, var(--acc-1), var(--acc-2)); border-radius: 12px;
  box-shadow: 0 6px 16px var(--acc-ombre);
}
.btn-primary:hover { background: linear-gradient(135deg, var(--acc-1), var(--acc-2)); filter: brightness(1.06); }
.btn-primary:disabled { background: var(--trait-fonce); box-shadow: none; filter: none; }
.btn-ghost { border-radius: 12px; background: var(--verre); border-color: var(--trait); }
input, select, textarea { border-radius: 10px; }

/* Navigation : barre latérale et barre du haut en verre. */
.sidebar { background: var(--nav); border-right: 1px solid var(--verre-bord); -webkit-backdrop-filter: blur(20px); backdrop-filter: blur(20px); }
.brand { border-bottom-color: var(--trait-clair); }
.navbtn { color: var(--nav-encre); border-radius: 12px; }
.navbtn:hover { background: var(--nav-survol); color: var(--nav-encre-clair); }
.navbtn.active { background: linear-gradient(135deg, var(--acc-1), var(--acc-2)); color: #FFFFFF; box-shadow: 0 6px 16px var(--acc-ombre); }
.brand-name { letter-spacing: 1px; font-size: 18px; }
.theme-option { border-radius: 12px; }
@media (max-width: 780px) {
  .mobile-topbar { background: var(--nav); border-bottom: 1px solid var(--trait-clair); -webkit-backdrop-filter: blur(20px); backdrop-filter: blur(20px); color: var(--encre); }
  .mobile-menu-btn { color: var(--encre); }
  .sidebar { background: var(--verre-fort); }
}

/* Bouton micro flottant. */
.micro-flottant-btn { background: linear-gradient(135deg, var(--acc-1), var(--acc-2) 60%, #F08A4B); box-shadow: 0 12px 26px var(--acc-ombre); }
.micro-flottant-btn:hover { background: linear-gradient(135deg, var(--acc-1), var(--acc-2) 60%, #F08A4B); filter: brightness(1.06); }

/* Pastilles de couleur (Paramètres → Apparence). */
.accent-choix { display: flex; gap: 8px; margin-top: 10px; flex-wrap: wrap; }
.accent-option { display: inline-flex; align-items: center; gap: 8px; padding: 8px 14px 8px 8px; border-radius: 999px; border: 1px solid var(--trait); background: var(--verre); color: var(--encre-2); font: inherit; font-size: 14px; cursor: pointer; min-height: 44px; }
.accent-option.actif { border-color: var(--encre); color: var(--encre); font-weight: 700; }
.accent-pastille { width: 26px; height: 26px; border-radius: 50%; }
.accent-violet .accent-pastille { background: linear-gradient(135deg, #2F62DB, #8B5CF6); }
.accent-bleu .accent-pastille { background: linear-gradient(135deg, #1A47C8, #1FA8E4); }
.accent-vert .accent-pastille { background: linear-gradient(135deg, #2457C5, #10A07A); }

/* --- Tableau de bord Signature --- */
.sig-dashboard { display: flex; flex-direction: column; gap: 16px; max-width: 760px; }
.sig-dashboard > .card { margin-bottom: 0; }
.sig-entete { display: flex; align-items: center; gap: 12px; }
.sig-avatar { width: 48px; height: 48px; border-radius: 50%; padding: 2px; background: linear-gradient(135deg, #3B86C4, var(--acc-2), #E8873A); flex-shrink: 0; }
.sig-avatar span { width: 100%; height: 100%; border-radius: 50%; background: var(--carte); display: flex; align-items: center; justify-content: center; font-weight: 800; font-size: 14px; color: var(--acc-texte); }
.sig-date { font-size: 13px; color: var(--encre-3); }
.sig-salut { margin: 0; font-weight: 800; font-size: 22px; letter-spacing: -0.3px; }
.sig-bandeau-tete { display: flex; justify-content: space-between; align-items: center; margin: 0 2px -4px; }
.sig-bandeau-mois { font-weight: 700; font-size: 14px; color: var(--encre-2); }
.sig-bandeau-nav { display: inline-flex; align-items: center; gap: 4px; }
.sig-fleche { width: 32px; height: 32px; border-radius: 50%; border: 1px solid var(--verre-bord); background: var(--verre); color: var(--encre-2); display: inline-flex; align-items: center; justify-content: center; cursor: pointer; }
.sig-fleche:disabled { opacity: 0.35; cursor: default; }
.sig-semaines { display: flex; overflow-x: auto; scroll-snap-type: x mandatory; -webkit-overflow-scrolling: touch; scrollbar-width: none; overscroll-behavior-x: contain; }
.sig-semaines::-webkit-scrollbar { display: none; }
.sig-semaine { flex: 0 0 100%; scroll-snap-align: start; scroll-snap-stop: always; display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 6px; padding: 4px 0 8px; }
.sig-jour { display: flex; flex-direction: column; align-items: center; gap: 2px; padding: 8px 0 7px; border: none; border-radius: 14px; background: transparent; color: var(--encre); font: inherit; cursor: pointer; min-height: 44px; }
.sig-jour-nom { font-size: 11px; color: var(--encre-3); text-transform: capitalize; }
.sig-jour-num { font-weight: 700; font-size: 15px; }
.sig-jour-point { width: 5px; height: 5px; border-radius: 50%; margin-top: 2px; }
.sig-jour-point.plein { background: var(--acc-2); }
.sig-jour-point.fait { background: var(--encre-3); opacity: 0.55; }
.sig-jour.aujourdhui:not(.actif) .sig-jour-num { color: var(--acc-texte); }
.sig-jour.aujourdhui:not(.actif) { box-shadow: inset 0 0 0 1.5px var(--acc-mi, var(--acc-2)); }
.sig-hero-etat { position: relative; display: inline-flex; align-items: center; gap: 6px; margin-top: 4px; font-size: 13px; font-weight: 600; opacity: 0.95; }
.sig-jour.vacances .sig-jour-num { color: var(--vacances-2); }
.sig-jour.actif { background: linear-gradient(160deg, var(--acc-1), var(--acc-2)); color: #FFFFFF; box-shadow: 0 8px 18px var(--acc-ombre); }
.sig-jour.actif .sig-jour-nom { color: rgba(255,255,255,0.88); }
.sig-jour.actif .sig-jour-point.plein { background: #FFFFFF; }
.sig-hero { position: relative; overflow: hidden; border-radius: 26px; padding: 18px; color: #FFFFFF;
  background: radial-gradient(circle at 100% 0%, rgba(255,170,110,0.70) 0%, rgba(255,170,110,0) 45%), linear-gradient(135deg, var(--acc-1) 0%, var(--acc-mi) 55%, var(--acc-2) 100%);
  box-shadow: 0 18px 36px var(--acc-ombre); }
.sig-hero-cercle { position: absolute; border-radius: 50%; border: 1px solid rgba(255,255,255,0.16); pointer-events: none; }
.sig-hero-cercle.grand { right: -40px; bottom: -60px; width: 180px; height: 180px; }
.sig-hero-cercle.petit { right: -10px; bottom: -30px; width: 120px; height: 120px; }
.sig-hero-haut { display: flex; justify-content: space-between; align-items: center; gap: 10px; position: relative; }
.sig-hero-titre { font-size: 13px; font-weight: 600; opacity: 0.92; }
.sig-meteo { background: rgba(255,255,255,0.18); border: 1px solid rgba(255,255,255,0.25); border-radius: 999px; padding: 5px 11px; font-size: 12.5px; font-weight: 600; white-space: nowrap; }
.sig-hero-nombre { position: relative; font-weight: 800; font-size: 28px; letter-spacing: -0.5px; margin-top: 6px; }
.sig-prochaine { position: relative; margin-top: 14px; background: rgba(255,255,255,0.16); border: 1px solid rgba(255,255,255,0.22); border-radius: 18px; padding: 10px 10px 10px 14px; display: flex; align-items: center; gap: 12px; }
.sig-prochaine-texte { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; text-align: left; background: none; border: none; padding: 2px 0; color: inherit; font: inherit; cursor: pointer; }
.sig-prochaine-quand { font-size: 12px; opacity: 0.88; }
.sig-prochaine-titre { font-weight: 700; font-size: 15px; }
.sig-prochaine-client { font-size: 12.5px; opacity: 0.88; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sig-itineraire { width: 46px; height: 46px; border-radius: 14px; background: #FFFFFF; color: var(--acc-1); display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
.sig-raccourcis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
.sig-raccourci { display: flex; flex-direction: column; align-items: center; gap: 6px; background: none; border: none; padding: 0; color: var(--encre); font: inherit; cursor: pointer; }
.sig-raccourci-icone { width: 58px; height: 58px; border-radius: 18px; background: var(--verre); border: 1px solid var(--verre-bord); box-shadow: var(--ombre-carte); display: flex; align-items: center; justify-content: center; -webkit-backdrop-filter: blur(14px); backdrop-filter: blur(14px); }
.sig-raccourci-icone.ton-acc { color: var(--acc-texte); }
.sig-raccourci-icone.ton-acc2 { color: var(--acc-icone-2); }
.sig-raccourci-icone.ton-orange { color: var(--orange); }
.sig-raccourci-label { font-size: 12.5px; font-weight: 600; }
.sig-compteurs { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
@media (min-width: 900px) { .sig-compteurs { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
.sig-compteur { display: flex; align-items: center; gap: 10px; text-align: left; background: var(--verre); border: 1px solid var(--verre-bord); border-radius: 20px; padding: 12px 14px; box-shadow: var(--ombre-carte); color: var(--encre-2); font: inherit; cursor: pointer; min-height: 64px; -webkit-backdrop-filter: blur(14px); backdrop-filter: blur(14px); }
.sig-compteur-valeur { font-weight: 800; font-size: 26px; line-height: 1; -webkit-background-clip: text; background-clip: text; color: transparent; }
.sig-compteur-valeur.ton-acc { background-image: linear-gradient(135deg, var(--acc-chiffre-1), var(--acc-chiffre-2)); }
.sig-compteur-valeur.ton-orange { background-image: linear-gradient(135deg, var(--orange-1), var(--orange-2)); }
.sig-compteur-label { font-size: 12.5px; line-height: 1.25; }
.sig-carte-tete { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 10px; }
.sig-carte-tete h3 { margin: 0; }
.sig-lien { background: none; border: none; color: var(--acc-texte); font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; padding: 6px 0; }
.sig-frise { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
.sig-frise-item { position: relative; display: flex; align-items: flex-start; gap: 12px; padding: 0 0 14px 28px; }
.sig-frise-item:last-child { padding-bottom: 0; }
.sig-frise-item::before { content: ""; position: absolute; left: 4px; top: 21px; bottom: -2px; width: 2px; background: var(--trait); }
.sig-frise-item:last-child::before { display: none; }
.sig-frise-point { position: absolute; left: -4px; top: 1px; width: 18px; height: 18px; padding: 0; border-radius: 50%; border: 2px solid var(--trait-fonce); background: var(--carte); color: #FFFFFF; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; }
.sig-frise-item.fait .sig-frise-point { border: none; background: var(--vert); }
.sig-frise-item.fait .sig-frise-titre { text-decoration: line-through; text-decoration-color: var(--encre-3); color: var(--encre-3); }
.sig-frise-item.fait .sig-frise-heure, .sig-frise-item.fait .sig-frise-client { opacity: 0.7; }
.sig-frise-item.actif .sig-frise-point { border: none; background: linear-gradient(135deg, var(--acc-1), var(--acc-2)); }
.sig-frise-texte { flex: 1; min-width: 0; display: flex; flex-direction: column; text-align: left; background: none; border: none; padding: 0; color: var(--encre); font: inherit; cursor: pointer; }
.sig-frise-heure { font-size: 12px; font-weight: 600; color: var(--encre-3); }
.sig-frise-item.actif .sig-frise-heure { color: var(--acc-texte); }
.sig-frise-titre { font-weight: 600; font-size: 15px; }
.sig-frise-client { font-size: 12.5px; color: var(--encre-3); }
.monthly-recap-item { background: var(--acc-doux); border-radius: 14px; }
.monthly-recap-value { font-weight: 800; font-size: 26px; color: var(--acc-texte); }
.logout-link:hover { color: var(--nav-encre-clair); }
/* L'écran d'accueil garde sa typographie d'origine. */
.bienvenue-salut, .bienvenue-mark { font-family: 'Barlow Condensed', sans-serif; }

/* ---- Planning : affichage agrandi (lisible sur le terrain) ---- */
.planning-day > h3 { font-size: 22px; font-weight: 800; letter-spacing: -0.3px; margin-bottom: 14px; text-transform: capitalize; }
.planning-day .list { gap: 14px; }
.planning-day .list > li.row {
  display: grid; grid-template-columns: 40px minmax(0, 1fr); align-items: start; column-gap: 14px; row-gap: 14px;
  padding: 16px; border-radius: 18px; background: var(--verre); border: 1px solid var(--verre-bord); box-shadow: var(--ombre-carte);
}
.planning-day .list > li.row:hover { background: var(--verre); }
.planning-day .list > li.row .check-circle { width: 36px; height: 36px; margin-top: 2px; }
.planning-day .list > li.row .check-circle svg { width: 18px; height: 18px; }
.planning-day .row-title { font-size: 19px; font-weight: 700; line-height: 1.25; }
.planning-day .row-sub { font-size: 16px; margin-top: 4px; color: var(--encre-2); }
.planning-day .adresse-lien, .planning-day .telephone-lien { font-size: 16px; margin-top: 8px; gap: 8px; }
.planning-day .adresse-lien svg, .planning-day .telephone-lien svg { width: 18px; height: 18px; }
.planning-day .tache-notes { font-size: 15.5px; line-height: 1.4; padding: 10px 12px; border-radius: 10px; margin-top: 10px; }
.planning-day .tache-actions { margin-top: 14px; }
.planning-day .tache-actions .btn-action { min-height: 48px; padding: 10px 18px; font-size: 16px; border-radius: 12px; }
/* Boutons en bas de la carte : trois boutons de même taille, côte à côte. */
.planning-day .list > li.row > .groupe-modifier { grid-column: 1 / -1; display: grid; grid-template-columns: repeat(3, minmax(0, 170px)); gap: 10px; padding-top: 12px; border-top: 1px solid var(--verre-bord); }
.planning-day .list > li.row > .groupe-modifier > button { width: 100%; min-width: 0; margin: 0; box-sizing: border-box; min-height: 46px; padding: 8px 6px; font-size: 15px; font-weight: 600; display: inline-flex; align-items: center; justify-content: center; gap: 6px; border-radius: 12px; white-space: nowrap; }
.planning-day .list > li.row > .groupe-modifier .delete-confirm-group { grid-column: 1 / -1; display: flex; gap: 8px; }
.planning-day .list > li.row > .groupe-modifier .delete-confirm-group button { flex: 1; margin: 0; min-height: 46px; font-size: 15px; border-radius: 12px; }
@media (max-width: 480px) { .planning-day .list > li.row > .groupe-modifier > button { font-size: 14px; gap: 0; padding: 8px 4px; } .planning-day .list > li.row > .groupe-modifier > button svg { display: none; } }
.planning-day .list > li.row > .pill { grid-column: 1 / -1; justify-self: start; font-size: 14px; padding: 7px 14px; }
.planning-day .row.done .row-title { color: var(--encre-3); }


/* ---------- Fluides frigorigènes ---------- */
.fl-pastille { display: inline-flex; align-items: center; padding: 2px 9px; border-radius: 999px; font-size: 12px; font-weight: 700; color: var(--fl); background: color-mix(in srgb, var(--fl) 16%, transparent); border: 1px solid color-mix(in srgb, var(--fl) 45%, transparent); vertical-align: middle; white-space: nowrap; }
.fl-onglets { flex-wrap: wrap; }
.fl-barre-fluide { display: flex; gap: 10px; align-items: flex-end; margin-bottom: 14px; }
.fl-select { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--encre-3); }
.fl-select select { width: 100%; font-size: 17px; font-weight: 700; padding: 12px 14px; border-radius: 14px; border: 2px solid var(--fl); color: var(--encre); background: color-mix(in srgb, var(--fl) 12%, var(--carte)); }
.fl-ajout { display: inline-flex; align-items: center; gap: 6px; min-height: 50px; white-space: nowrap; }
.fl-trio { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin-bottom: 16px; }
.fl-trio div { display: flex; flex-direction: column; padding: 12px; border-radius: 14px; background: var(--verre, var(--carte)); border: 1px solid var(--verre-bord, var(--trait)); border-top: 3px solid var(--fl); }
.fl-trio span { font-size: 12px; color: var(--encre-3); line-height: 1.25; }
.fl-trio strong { font-size: 20px; margin-top: 4px; }
.fl-groupe-tete h3 { display: flex; align-items: center; gap: 8px; margin-bottom: 2px; }
.fl-groupe .row-title { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.fl-bouteille { align-items: flex-start; gap: 12px; }
.fl-jauge { height: 8px; border-radius: 6px; background: var(--fond-doux); margin: 8px 0 6px; overflow: hidden; }
.fl-jauge span { display: block; height: 100%; border-radius: 6px; }
.fl-actions-bouteille { display: flex; gap: 8px; margin-top: 8px; flex-wrap: wrap; }
.fl-cartes { list-style: none; margin: 10px 0 0; padding: 0; display: flex; flex-direction: column; gap: 12px; }
.fl-carte-bouteille { padding: 14px; border-radius: 16px; background: var(--fond-doux); border-left: 4px solid var(--fl); }
.fl-cb-tete { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
.fl-cb-numero { font-size: 17px; font-weight: 800; color: var(--encre); }
.fl-cb-origine { font-size: 12.5px; color: var(--encre-3); margin-top: 2px; }
.fl-cb-reste { display: flex; flex-direction: column; align-items: flex-end; flex-shrink: 0; }
.fl-cb-reste strong { font-size: 26px; line-height: 1.05; color: var(--encre); white-space: nowrap; }
.fl-cb-reste span { font-size: 12px; color: var(--encre-3); text-transform: uppercase; letter-spacing: .04em; }
.fl-cb-jauge { display: flex; align-items: center; gap: 10px; margin: 10px 0 4px; }
.fl-cb-jauge .fl-jauge { flex: 1; height: 12px; margin: 0; background: var(--carte); }
.fl-cb-jauge > span { font-size: 13px; font-weight: 700; color: var(--encre-2); white-space: nowrap; }
.fl-cb-alerte { margin-top: 6px; padding: 6px 10px; border-radius: 10px; font-size: 13px; font-weight: 600; background: rgba(232,135,58,0.15); color: var(--orange, #E8873A); }
.fl-cb-chiffres { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 10px; }
.fl-cb-chiffres div { display: flex; flex-direction: column; padding: 8px 10px; border-radius: 12px; background: var(--carte); }
.fl-cb-chiffres span { font-size: 12px; color: var(--encre-3); }
.fl-cb-chiffres strong { font-size: 17px; color: var(--encre); }
.fl-cb-chiffres em { font-style: normal; font-size: 11.5px; color: var(--encre-3); }
.fl-actions-bouteille .active { background: color-mix(in srgb, var(--fl) 18%, transparent); }
.fl-cb-historique { margin-top: 10px; border-top: 1px solid var(--trait); padding-top: 6px; }
.fl-cb-ligne { display: grid; grid-template-columns: 74px minmax(0, 1fr) auto; gap: 8px; align-items: baseline; padding: 7px 0; border-bottom: 1px dashed var(--trait); font-size: 13.5px; color: var(--encre-2); }
.fl-cb-ligne > span:first-child { color: var(--encre-3); font-size: 12.5px; }
.fl-cb-ligne em { display: block; font-style: normal; font-size: 12px; color: var(--encre-3); }
.fl-cb-ligne strong { white-space: nowrap; color: var(--encre); }
.fl-cb-ligne strong.charge { color: var(--vert); }
.fl-cb-ligne strong.recuperation { color: var(--orange, #E8873A); }
.fl-cb-ligne.depart, .fl-cb-ligne.total { font-weight: 600; }
.fl-cb-ligne.total { border-bottom: 0; }
.fl-form .form-grid > * { min-width: 0; }
.fl-form .form-grid label select, .fl-form .form-grid label input { width: 100%; min-width: 0; box-sizing: border-box; }
.fl-actions-bouteille .btn-ghost.small { padding-left: 10px; padding-right: 10px; }
.fl-lignes .fl-rapport-ajout { align-items: center; justify-content: space-between; }
.fl-lignes { display: flex; flex-direction: column; gap: 10px; margin: 12px 0; }
.fl-lignes > .fl-rapport-ligne select, .fl-lignes > .fl-rapport-ligne > input { width: 100%; box-sizing: border-box; }
.fl-form-bouteille h4 { margin: 0 0 4px; font-size: 16px; }
.fl-toggle { display: flex; gap: 8px; margin: 8px 0 14px; flex-wrap: wrap; }
.fl-mode { display: flex; gap: 6px; margin: 6px 0 8px; }
.fl-pesee { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 8px; }
.fl-pesee label { min-width: 0; }
.fl-pesee input { width: 100%; min-width: 0; box-sizing: border-box; }
.fl-pesee .hint { grid-column: 1 / -1; font-weight: 600; color: var(--acc-texte, var(--encre)); }
.fl-op { width: 34px; height: 34px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; font-weight: 800; font-size: 18px; flex-shrink: 0; }
.fl-op.charge { background: rgba(91,180,120,0.18); color: var(--vert); }
.fl-op.recuperation { background: rgba(232,135,58,0.18); color: var(--orange, #E8873A); }
.fl-mouvement { gap: 12px; align-items: flex-start; }
.fl-machine { display: flex; gap: 10px; align-items: center; margin: 8px 0; font-size: 14px; color: var(--encre-2); }
.fl-totaux { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin: 14px 0; }
.fl-totaux div, .fl-bilan-grille div { display: flex; flex-direction: column; padding: 10px 12px; border-radius: 12px; background: var(--fond-doux); }
.fl-totaux span, .fl-bilan-grille span { font-size: 12px; color: var(--encre-3); }
.fl-totaux strong, .fl-bilan-grille strong { font-size: 18px; }
.fl-bilan { display: flex; flex-direction: column; gap: 16px; margin-top: 10px; }
.fl-bilan-ligne { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; padding-bottom: 14px; border-bottom: 1px solid var(--trait); }
.fl-bilan-grille { align-self: stretch; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
@media (max-width: 520px) { .fl-bilan-grille { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
.fl-bilan-teq { font-size: 13px; color: var(--encre-3); }
.fl-bilan-tete { align-items: flex-end; gap: 10px; }
.fl-annee { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--encre-3); }
.fl-rapport-ligne { padding: 12px 14px; margin: 8px 0; border-radius: 14px; background: var(--fond-doux); border: 1px solid var(--verre-bord, var(--trait)); }
.fl-rapport-tete { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
.fl-rapport-tete .fl-toggle { margin: 0 0 8px; }
.fl-rapport-ajout { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 6px; }
.fl-replier { display: flex; align-items: center; gap: 6px; background: none; border: none; padding: 0; color: var(--encre); font: inherit; font-weight: 700; cursor: pointer; }
.hint.alerte { color: var(--orange, #E8873A); }

/* ---------- Barre de saisie de l'assistant ----------
   Une seule « pilule » : le texte, le micro et l'envoi dans le même cadre,
   posée sur un fondu (plus de bande sombre ni de trait). */
.assistant-saisie {
  background: linear-gradient(to bottom, transparent, var(--fond) 14px);
  border-top: 0; padding: 18px 0 calc(12px + env(safe-area-inset-bottom));
}
/* Défilement jusqu'au dernier message : il s'arrête au-dessus de la zone de
   saisie (qui reste collée en bas) au lieu de passer dessous. */
.assistant-fin { scroll-margin-bottom: calc(150px + env(safe-area-inset-bottom)); }
.assistant-saisie-ligne {
  align-items: flex-end; gap: 6px; padding: 5px 5px 5px 16px;
  border-radius: 28px; border: 1px solid var(--verre-bord, var(--trait));
  background: var(--verre-fort, var(--carte));
  -webkit-backdrop-filter: blur(18px); backdrop-filter: blur(18px);
  box-shadow: 0 8px 28px rgba(0,0,0,0.22);
  transition: border-color .2s ease, box-shadow .2s ease;
}
.assistant-saisie-ligne:focus-within { border-color: var(--acc-mi, var(--bleu)); box-shadow: 0 8px 28px rgba(0,0,0,0.22), 0 0 0 3px var(--acc-doux, rgba(80,120,255,0.18)); }
.assistant-saisie-ligne.en-ecoute { border-color: var(--rouge); box-shadow: 0 8px 28px rgba(0,0,0,0.22), 0 0 0 3px rgba(224,90,90,0.18); }
.assistant-saisie-ligne textarea {
  min-height: 0; height: auto; max-height: 140px; padding: 11px 0; line-height: 1.4; white-space: pre-wrap; overflow-wrap: anywhere; overflow-y: hidden;
  border: 0; border-radius: 0; background: transparent; box-shadow: none; outline: none;
}
.assistant-saisie-ligne textarea:focus, .assistant-saisie-ligne textarea:focus-visible { outline: none; box-shadow: none; }
.assistant-saisie-ligne textarea::placeholder { color: var(--encre-3); }
.assistant-micro, .assistant-envoyer { width: 42px; height: 42px; transition: background .2s ease, color .2s ease, opacity .2s ease, transform .1s ease; }
.assistant-micro:active:not(:disabled), .assistant-envoyer:active:not(:disabled) { transform: scale(0.94); }
.assistant-micro { background: linear-gradient(135deg, var(--acc-1, var(--bleu)), var(--acc-2, var(--bleu))); color: #fff; box-shadow: 0 4px 14px var(--acc-ombre, rgba(0,0,0,0.25)); }
.assistant-micro.en-ecoute { background: var(--rouge); box-shadow: none; }
/* Envoi : discret tant qu'il n'y a rien à envoyer, plein dès qu'on écrit
   (le micro passe alors en second plan). */
.assistant-envoyer { background: transparent; border: 0; color: var(--encre-3); }
.assistant-envoyer:disabled { opacity: 0.5; }
.assistant-saisie-ligne.a-texte .assistant-envoyer { background: linear-gradient(135deg, var(--acc-1, var(--bleu)), var(--acc-2, var(--bleu))); color: #fff; box-shadow: 0 4px 14px var(--acc-ombre, rgba(0,0,0,0.25)); opacity: 1; }
.assistant-saisie-ligne.a-texte .assistant-micro:not(.en-ecoute) { background: transparent; color: var(--encre-2); box-shadow: none; }
.assistant-info-micro { margin: 0 6px 8px; }
`;
