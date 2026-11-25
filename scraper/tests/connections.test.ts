import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as C from "../connections.ts";
import * as fetch from "../fetch.ts";
import * as karg from "../karg.ts";
import { clock, pyDumps } from "../pycompat.ts";

// The expected values below were produced by running scraper/connections.py on the same inputs
// (frozen date 2026-11-08), so they pin the port to the Python behaviour.
const FIXTURE: Record<string, any> = {
 "projects": {
  "projects": [
   {
    "id": "p1",
    "developer_group": "Alpha Build",
    "developer_slug": "alpha",
    "developer": "Alpha",
    "developer_am": "Ալֆա",
    "developer_rep": {
     "grade": "B",
     "score": 70.5,
     "research": {
      "role": "developer",
      "verify_links": [
       {
        "url": "https://v/1"
       },
       {
        "title": "no url"
       }
      ],
      "notable_cases": [
       {
        "case_number": "ԵԴ/1"
       },
       {
        "title": "no number"
       }
      ],
      "searched_names": [
       "Alpha"
      ],
      "legal_entities": [
       {
        "name_hy": "x"
       },
       {}
      ],
      "court": {
       "respondent_by_individuals": 3
      }
     }
    }
   },
   {
    "id": "p2",
    "developer_group": "Alpha Build",
    "developer_slug": "alpha",
    "developer": "Alpha"
   },
   {
    "id": "p3",
    "developer": "Gamma",
    "developer_slug": null
   },
   {
    "id": "p4",
    "developer": "Unknown developer"
   },
   {
    "id": "p5"
   }
  ]
 },
 "raw": {
  "generated": "2026-09-21",
  "developers": [
   {
    "group": "Alpha Build",
    "slug": "alpha",
    "projects": 1,
    "grade": null,
    "score": null,
    "role": null,
    "project_ids": [],
    "verify_links": [],
    "cases": [],
    "resolved": [
     {
      "name_hy": "«ԱԼՖԱ» ՍՊԸ",
      "name_en": null,
      "tax_id": "00000001",
      "evidence_url": "https://karg.am/company/00000001?lang=hy",
      "match": "tax_id"
     },
     {
      "name_hy": "Բետա",
      "name_en": null,
      "tax_id": "00000002",
      "evidence_url": null,
      "match": "name",
      "matched_name": "ԲԵՏԱ"
     },
     {
      "name_hy": "Անհայտ",
      "name_en": null,
      "tax_id": null,
      "evidence_url": null,
      "match": null,
      "search_url": "https://karg.am/search?q=x"
     }
    ]
   },
   {
    "group": "Gamma",
    "slug": null,
    "projects": 1,
    "grade": "C",
    "score": 40.0,
    "role": null,
    "project_ids": [
     "p3"
    ],
    "verify_links": [],
    "cases": [],
    "resolved": [
     {
      "name_hy": "ԳԱՄՄԱ",
      "name_en": null,
      "tax_id": "00000003",
      "evidence_url": "https://e-register.moj.am/g",
      "match": "tax_id"
     },
     {
      "name_hy": "Դելտա",
      "name_en": null,
      "tax_id": "00000004",
      "evidence_url": null,
      "match": "tax_id"
     }
    ]
   }
  ],
  "companies": {
   "00000001": {
    "tax_id": "00000001",
    "name": "«ԱԼՖԱ» ՍՊԸ",
    "status": "active",
    "address": "ԵՐԵՎԱՆ ԱԲՈՎՅԱՆ 5",
    "director": "Արամ Արամյան, X",
    "founders": []
   },
   "00000002": {
    "tax_id": "00000002",
    "name": "ԲԵՏԱ",
    "status": "active",
    "address": "Երևան, Աբովյան փող. 5",
    "founders": []
   },
   "00000003": {
    "tax_id": "00000003",
    "name": "«ԳԱՄՄԱ» ՓԲԸ",
    "status": "active",
    "address": "Գյումրի",
    "founders": []
   },
   "00000004": {
    "tax_id": "00000004",
    "name": "ԴԵԼՏԱ",
    "status": "active",
    "founders": []
   },
   "12345": {
    "tax_id": "12345",
    "name": "ԷՊՍԻԼՈՆ",
    "status": "inactive",
    "address": "ԵՐԵՎԱՆ",
    "partial": true,
    "founders": []
   },
   "00000005": {
    "tax_id": "00000005",
    "name": "ԶԵՏԱ",
    "status": "active",
    "address": "ԵՐԵՎԱՆ ԱԲՈՎՅԱՆ Փ. 5, բն. 7",
    "founders": [],
    "partial": true
   }
  },
  "people": {
   "k1": {
    "key": "k1",
    "name": "ԱՐԱՄ ԱՐԱՄՅԱՆ",
    "companies": [
     {
      "tax_id": "00000001",
      "share": 50.0
     },
     {
      "tax_id": "00000003",
      "share": 20.0
     },
     {
      "tax_id": "99999999",
      "share": 5.0
     }
    ]
   },
   "k2": {
    "key": "k2",
    "name": "Բաբկեն Բաբկենյան",
    "companies": [
     {
      "tax_id": "00000001",
      "share": 50.0
     }
    ]
   },
   "k3": {
    "key": "k3",
    "name": "«ԱԲԳ» ՍՊԸ",
    "companies": [
     {
      "tax_id": "00000001",
      "share": 1.0
     }
    ]
   },
   "k4": {
    "key": "k4",
    "name": "Գևորգ Արամյան",
    "companies": [
     {
      "tax_id": "00000002",
      "share": 10.0
     },
     {
      "tax_id": "12345",
      "share": 16.5
     }
    ]
   },
   "k5": {
    "key": "k5",
    "name": "Արամ Արամյան",
    "companies": [
     {
      "tax_id": "00000005",
      "share": null
     }
    ]
   }
  },
  "bankruptcy": {
   "00000003": [
    {
     "case_number": "ԵԴ/9",
     "claimant": "Այլ",
     "respondent": "ԳԱՄՄԱ",
     "case_id": 91,
     "filed": "2024-01-01"
    }
   ],
   "00000002": [
    {
     "case_number": "ԵԴ/8",
     "claimant": "Բետա ՍՊԸ",
     "respondent": "Բետա",
     "case_id": 81
    }
   ],
   "12345": [
    {
     "case_number": "ԵԴ/7",
     "claimant": "Այլ",
     "respondent": "Էպսիլոն",
     "case_id": null
    }
   ]
  }
 },
 "register": {
  "00000001": {
   "name": "«ԱԼՖԱ» ՍՊԸ",
   "active": true,
   "address": "ԵՐԵՎԱՆ, ԱԲՈՎՅԱՆ Փ. 5",
   "registered": "01/02/2020",
   "url": "https://e-register.moj.am/x1",
   "checked": "2026-09-28",
   "declarations": [
    {
     "url": "https://d/2",
     "approved": "01/01/2024",
     "owners": [
      {
       "first": "Արամ",
       "last": "Արամյան",
       "share": 60
      },
      {
       "first": "Նոր",
       "last": "Սեփականատեր",
       "share": 40
      }
     ]
    },
    {
     "url": "https://d/1",
     "approved": "01/01/2020",
     "owners": [
      {
       "first": "Բաբկեն",
       "last": "Բաբկենյան",
       "share": 100
      }
     ]
    }
   ]
  },
  "00000003": {
   "name": "ԳԱՄՄԱ ՓԲԸ",
   "active": false,
   "address": "ԳՅՈՒՄՐԻ",
   "registered": "05.05.2015",
   "checked": "2026-09-01",
   "declarations": [
    {
     "url": "https://d/3",
     "approved": "02/02/2022",
     "owners": [
      {
       "first": "Արամ",
       "last": "Արամյան",
       "share": 33.333333
      }
     ]
    }
   ]
  },
  "00000002": {
   "error": "boom"
  },
  "00000005": {
   "name": "ԶԵՏԱ ՍՊԸ",
   "active": true,
   "address": "ԵՐԵՎԱՆ ԱԲՈՎՅԱՆ Փ. 5",
   "checked": "2026-09-30",
   "declarations": [
    {
     "url": "https://d/5",
     "approved": "03/03/2023",
     "owners": [
      {
       "first": "Արամ",
       "last": "Արամյան",
       "share": 100
      }
     ]
    }
   ]
  }
 },
 "notices": {
  "00000003": {
   "notices": [
    {
     "title": "Գամմա սնանկ",
     "url": "https://azdarar.am/1",
     "published": "2025-01-01"
    },
    {
     "title": "x",
     "url": null
    }
   ],
   "verdict": {
    "status": "declared",
    "notice": {
     "title": "Գամմա սնանկ",
     "url": "https://azdarar.am/1"
    }
   }
  },
  "00000001": {
   "notices": []
  }
 },
 "manual": {
  "companies": {
   "00000002": {
    "name": "Բետա Fixed",
    "status": "case",
    "source_url": "https://src",
    "note": "hand",
    "form": "ՍՊԸ"
   }
  },
  "drop_companies": [
   "00000004"
  ]
 },
 "family": {
  "ties": [
   {
    "a": "k4",
    "b": "k1",
    "relation": "brothers",
    "source_url": "https://doc",
    "note": "n"
   },
   {
    "a": "k1",
    "b": "k2",
    "_example": true
   },
   {
    "a": "",
    "b": "k2"
   },
   {
    "a": "Գևորգ Արամյան",
    "b": "nobody"
   }
  ]
 }
};
const EXPECTED_GRAPH: Record<string, any> = {
 "meta": {
  "generated": "2026-11-08",
  "crawled": "2026-09-21",
  "developers": 2,
  "companies": 5,
  "people": 5,
  "edges": 16,
  "matched_by_tax_id": 2,
  "matched_by_name": 1,
  "unresolved_entities": 1,
  "linked_clusters": 1,
  "family_ties": 1,
  "family_leads": 3,
  "bankruptcies": {
   "case": 1,
   "declared": 2
  },
  "confirmed_bankruptcies": 2,
  "azdarar_checked": 2,
  "register_checked": 3,
  "register_date": "2026-09-30",
  "owners_confirmed": 4,
  "owners_former": 1,
  "owners_unconfirmed": 2,
  "owners_dropped": 0,
  "sources": [
   {
    "title": "e-register.moj.am — state register of legal entities",
    "url": "https://e-register.moj.am/hy/search/companies"
   },
   {
    "title": "e-register.moj.am — company search by tax id",
    "url": "https://e-register.moj.am/hy/search/companies"
   },
   {
    "title": "datalex.am — judicial information system",
    "url": "https://datalex.am/?app=AppCaseSearch"
   },
   {
    "title": "azdarar.am — official bulletin (bankruptcy notices)",
    "url": "https://www.azdarar.am/"
   }
  ]
 },
 "nodes": [
  {
   "id": "dev:alpha",
   "type": "developer",
   "label": "Alpha Build",
   "projects": 2,
   "grade": "B",
   "score": 70.5,
   "role": "developer",
   "slug": "alpha",
   "project_ids": [
    "p1",
    "p2"
   ],
   "lawsuits": 3,
   "cases": [
    {
     "case_number": "ԵԴ/1"
    }
   ],
   "sources": [
    {
     "title": "Projects on the map",
     "url": "index.html#dev=Alpha%20Build",
     "kind": "map"
    },
    {
     "url": "https://v/1"
    }
   ],
   "component": 0,
   "component_developers": 2
  },
  {
   "id": "dev:GAMMA",
   "type": "developer",
   "label": "Gamma",
   "projects": 1,
   "grade": "C",
   "score": 40.0,
   "role": null,
   "slug": null,
   "project_ids": [
    "p3"
   ],
   "lawsuits": null,
   "cases": [],
   "sources": [
    {
     "title": "Projects on the map",
     "url": "index.html#dev=Gamma",
     "kind": "map"
    }
   ],
   "component": 0,
   "component_developers": 2
  },
  {
   "id": "co:00000001",
   "type": "company",
   "label": "ԱԼՖԱ",
   "tax_id": "00000001",
   "status": "active",
   "form": null,
   "registered": "2020-02-01",
   "address": "ԵՐԵՎԱՆ, ԱԲՈՎՅԱՆ Փ. 5",
   "nace": null,
   "director": "Արամ Արամյան, X",
   "court_cases": null,
   "bankruptcy": null,
   "partial": null,
   "former_name": null,
   "developers": [
    "dev:alpha"
   ],
   "sources": [
    {
     "title": "Company in the state register",
     "url": "https://e-register.moj.am/x1",
     "kind": "register"
    },
    {
     "title": "Latest beneficial-owner declaration",
     "url": "https://d/2",
     "note": "01/01/2024",
     "kind": "declaration_latest"
    }
   ],
   "component": 0,
   "component_developers": 2
  },
  {
   "id": "co:00000002",
   "type": "company",
   "label": "Բետա Fixed",
   "tax_id": "00000002",
   "status": "active",
   "form": "ՍՊԸ",
   "registered": null,
   "address": "Երևան, Աբովյան փող. 5",
   "nace": null,
   "director": null,
   "court_cases": null,
   "bankruptcy": {
    "status": "case",
    "basis": "hand",
    "notice": null,
    "cases": [
     {
      "case_number": "ԵԴ/8",
      "claimant": "Բետա ՍՊԸ",
      "respondent": "Բետա",
      "filed": null,
      "url": "https://datalex.am/?app=AppCaseSearch&case_id=81"
     }
    ],
    "creditor_cases": [],
    "confirmed_by": "https://src",
    "note": "hand",
    "sources": [
     {
      "title": "datalex.am — case ԵԴ/8",
      "url": "https://datalex.am/?app=AppCaseSearch&case_id=81"
     },
     {
      "title": "datalex.am — search the party",
      "url": "https://datalex.am/?app=AppCaseSearch",
      "note": "type «Բետա Fixed» into the respondent field"
     }
    ]
   },
   "partial": null,
   "former_name": null,
   "developers": [
    "dev:alpha"
   ],
   "sources": [
    {
     "title": "Company in the state register",
     "url": "https://e-register.moj.am/hy/search/companies?query=00000002",
     "kind": "register"
    }
   ],
   "component": 0,
   "component_developers": 2
  },
  {
   "id": "co:00000003",
   "type": "company",
   "label": "ԳԱՄՄԱ",
   "tax_id": "00000003",
   "status": "inactive",
   "form": null,
   "registered": "2015-05-05",
   "address": "ԳՅՈՒՄՐԻ",
   "nace": null,
   "director": null,
   "court_cases": null,
   "bankruptcy": {
    "status": "declared",
    "basis": "azdarar.am notice: Գամմա սնանկ",
    "notice": {
     "title": "Գամմա սնանկ",
     "url": "https://azdarar.am/1"
    },
    "cases": [
     {
      "case_number": "ԵԴ/9",
      "claimant": "Այլ",
      "respondent": "ԳԱՄՄԱ",
      "filed": "2024-01-01",
      "url": "https://datalex.am/?app=AppCaseSearch&case_id=91"
     }
    ],
    "creditor_cases": [],
    "confirmed_by": "https://azdarar.am/1",
    "note": null,
    "sources": [
     {
      "title": "datalex.am — case ԵԴ/9",
      "url": "https://datalex.am/?app=AppCaseSearch&case_id=91"
     },
     {
      "title": "datalex.am — search the party",
      "url": "https://datalex.am/?app=AppCaseSearch",
      "note": "type «ԳԱՄՄԱ» into the respondent field"
     },
     {
      "title": "azdarar.am — Գամմա սնանկ",
      "url": "https://azdarar.am/1",
      "note": "2025-01-01",
      "kind": "notice",
      "of": "Գամմա սնանկ"
     }
    ]
   },
   "partial": null,
   "former_name": null,
   "developers": [
    "dev:GAMMA"
   ],
   "sources": [
    {
     "title": "Company in the state register",
     "url": "https://e-register.moj.am/hy/search/companies?query=00000003",
     "kind": "register"
    },
    {
     "title": "Latest beneficial-owner declaration",
     "url": "https://d/3",
     "note": "02/02/2022",
     "kind": "declaration_latest"
    },
    {
     "title": "azdarar.am — Գամմա սնանկ",
     "url": "https://azdarar.am/1",
     "note": "2025-01-01",
     "kind": "notice",
     "of": "Գամմա սնանկ"
    }
   ],
   "component": 0,
   "component_developers": 2
  },
  {
   "id": "co:12345",
   "type": "company",
   "label": "ԷՊՍԻԼՈՆ",
   "tax_id": "12345",
   "status": "inactive",
   "form": null,
   "registered": null,
   "address": "ԵՐԵՎԱՆ",
   "nace": null,
   "director": null,
   "court_cases": null,
   "bankruptcy": {
    "status": "declared",
    "basis": "a bankruptcy case against the company, and the register no longer shows it as active",
    "notice": null,
    "cases": [
     {
      "case_number": "ԵԴ/7",
      "claimant": "Այլ",
      "respondent": "Էպսիլոն",
      "filed": null,
      "url": null
     }
    ],
    "creditor_cases": [],
    "confirmed_by": null,
    "note": null,
    "sources": [
     {
      "title": "datalex.am — case ԵԴ/7",
      "url": "https://datalex.am/?app=AppCaseSearch&case_number=%D4%B5%D4%B4/7"
     },
     {
      "title": "datalex.am — search the party",
      "url": "https://datalex.am/?app=AppCaseSearch",
      "note": "type «ԷՊՍԻԼՈՆ» into the respondent field"
     }
    ]
   },
   "partial": true,
   "former_name": null,
   "developers": [],
   "sources": [
    {
     "title": "Company in the state register",
     "url": "https://e-register.moj.am/hy/search/companies?query=12345",
     "kind": "register"
    }
   ],
   "component": 0,
   "component_developers": 2
  },
  {
   "id": "co:00000005",
   "type": "company",
   "label": "ԶԵՏԱ",
   "tax_id": "00000005",
   "status": "active",
   "form": null,
   "registered": null,
   "address": "ԵՐԵՎԱՆ ԱԲՈՎՅԱՆ Փ. 5",
   "nace": null,
   "director": null,
   "court_cases": null,
   "bankruptcy": null,
   "partial": true,
   "former_name": null,
   "developers": [],
   "sources": [
    {
     "title": "Company in the state register",
     "url": "https://e-register.moj.am/hy/search/companies?query=00000005",
     "kind": "register"
    },
    {
     "title": "Latest beneficial-owner declaration",
     "url": "https://d/5",
     "note": "03/03/2023",
     "kind": "declaration_latest"
    }
   ],
   "component": 0,
   "component_developers": 2
  },
  {
   "id": "pe:k1",
   "type": "person",
   "label": "Արամ Արամյան",
   "component": 0,
   "component_developers": 2,
   "companies": 2,
   "sources": [
    {
     "title": "Owner declaration — ԱԼՖԱ",
     "url": "https://d/2",
     "note": "2024-01-01",
     "kind": "declaration",
     "of": "ԱԼՖԱ"
    },
    {
     "title": "Owner declaration — ԳԱՄՄԱ",
     "url": "https://d/3",
     "note": "2022-02-02",
     "kind": "declaration",
     "of": "ԳԱՄՄԱ"
    }
   ]
  },
  {
   "id": "pe:k2",
   "type": "person",
   "label": "Բաբկեն Բաբկենյան",
   "component": 0,
   "component_developers": 2,
   "companies": 1,
   "sources": [
    {
     "title": "Owner declaration — ԱԼՖԱ",
     "url": "https://d/1",
     "note": "2020-01-01",
     "kind": "declaration",
     "of": "ԱԼՖԱ"
    }
   ]
  },
  {
   "id": "pe:k4",
   "type": "person",
   "label": "Գևորգ Արամյան",
   "component": 0,
   "component_developers": 2,
   "companies": 2,
   "sources": []
  },
  {
   "id": "pe:k5",
   "type": "person",
   "label": "Արամ Արամյան",
   "component": 0,
   "component_developers": 2,
   "companies": 1,
   "sources": [
    {
     "title": "Owner declaration — ԶԵՏԱ",
     "url": "https://d/5",
     "note": "2023-03-03",
     "kind": "declaration",
     "of": "ԶԵՏԱ"
    }
   ]
  },
  {
   "id": "pe:00000001:ՆՈՐ_ՍԵՓԱԿԱՆԱՏԵՐ",
   "type": "person",
   "label": "Նոր Սեփականատեր",
   "component": 0,
   "component_developers": 2,
   "companies": 1,
   "sources": [
    {
     "title": "Owner declaration — ԱԼՖԱ",
     "url": "https://d/2",
     "note": "2024-01-01",
     "kind": "declaration",
     "of": "ԱԼՖԱ"
    }
   ]
  }
 ],
 "edges": [
  {
   "source": "dev:alpha",
   "target": "co:00000001",
   "kind": "entity",
   "label": "legal entity",
   "evidence": "https://e-register.moj.am/hy/search/companies?query=00000001",
   "match": "tax_id",
   "matched_name": null
  },
  {
   "source": "dev:alpha",
   "target": "co:00000002",
   "kind": "entity",
   "label": "legal entity (matched by name)",
   "evidence": null,
   "match": "name",
   "matched_name": "ԲԵՏԱ"
  },
  {
   "source": "dev:GAMMA",
   "target": "co:00000003",
   "kind": "entity",
   "label": "legal entity",
   "evidence": "https://e-register.moj.am/g",
   "match": "tax_id",
   "matched_name": null
  },
  {
   "source": "pe:k1",
   "target": "co:00000001",
   "kind": "founder",
   "label": "60%",
   "evidence": "https://d/2",
   "current": true,
   "declared": "2024-01-01",
   "until": null
  },
  {
   "source": "pe:k1",
   "target": "co:00000003",
   "kind": "founder",
   "label": "33.3333%",
   "evidence": "https://d/3",
   "current": true,
   "declared": "2022-02-02",
   "until": null
  },
  {
   "source": "pe:k2",
   "target": "co:00000001",
   "kind": "founder",
   "label": "100%",
   "evidence": "https://d/1",
   "current": false,
   "declared": "2020-01-01",
   "until": "2024-01-01"
  },
  {
   "source": "pe:k4",
   "target": "co:00000002",
   "kind": "founder",
   "label": "10.0%",
   "unconfirmed": true
  },
  {
   "source": "pe:k4",
   "target": "co:12345",
   "kind": "founder",
   "label": "16.5%",
   "unconfirmed": true
  },
  {
   "source": "pe:k5",
   "target": "co:00000005",
   "kind": "founder",
   "label": "100%",
   "evidence": "https://d/5",
   "current": true,
   "declared": "2023-03-03",
   "until": null
  },
  {
   "source": "pe:k5",
   "target": "co:00000001",
   "kind": "director",
   "label": "director"
  },
  {
   "source": "co:00000001",
   "target": "co:00000005",
   "kind": "address",
   "label": "same legal address",
   "detail": "ԵՐԵՎԱՆ ԱԲՈՎՅԱՆ 5"
  },
  {
   "source": "pe:00000001:ՆՈՐ_ՍԵՓԱԿԱՆԱՏԵՐ",
   "target": "co:00000001",
   "kind": "founder",
   "label": "40%",
   "evidence": "https://d/2",
   "current": true,
   "declared": "2024-01-01",
   "until": null
  },
  {
   "source": "pe:k4",
   "target": "pe:k1",
   "kind": "family",
   "label": "brothers",
   "evidence": "https://doc",
   "detail": "n"
  },
  {
   "source": "pe:k1",
   "target": "pe:k4",
   "kind": "family_lead",
   "label": "same surname in one cluster — possible relative, unverified"
  },
  {
   "source": "pe:k1",
   "target": "pe:k5",
   "kind": "same_person",
   "label": "same name — probably one person, two owner records"
  },
  {
   "source": "pe:k4",
   "target": "pe:k5",
   "kind": "family_lead",
   "label": "same surname in one cluster — possible relative, unverified"
  }
 ]
};
const EXPECTED_HELPERS: Record<string, any> = {
 "norm_address": {
  "ԵՐԵՎԱՆ ՔԱՆԱՔԵՌ-ԶԵՅԹՈՒՆ ԴՐՈՅԻ Փ. 13/1": "ԵՐԵՎԱՆ ՔԱՆԱՔԵՌ-ԶԵՅԹՈՒՆ ԴՐՈՅԻ 13/1",
  "Վ. Սարգսյան փող. 5, բն. 12": "ՎԵՐԻՆ ՍԱՐԳՍՅԱՆ 5 12",
  "ԳՅՈՒՄՐԻ, Ն. Արեշ 3 շենք": "ԳՅՈՒՄՐԻ ՆԵՐՔԻՆ ԱՐԵՇ 3",
  "Yerevan, Abovyan str. 4": "YEREVAN ABOVYAN STR. 4",
  "null": "",
  "  ": "",
  "ԿՈՏԱՅՔ ՄԱՐԶ, ԱԲՈՎՅԱՆ Գ. Պողոտա 2": "ԿՈՏԱՅՔ ՄԱՐԶ ԱԲՈՎՅԱՆ ԳԼԽԱՎՈՐ 2"
 },
 "display_name": {
  "ԳՐԻԳՈՐ ՏԻԳՐԱՆՅԱՆ": "Գրիգոր Տիգրանյան",
  "Գրիգոր Տիգրանյան": "Գրիգոր Տիգրանյան",
  "  ARAM  X-Y ": "Aram X-y",
  "null": "",
  "ԱՐԱՄ Մ.": "Արամ Մ."
 },
 "surname": {
  "Արամ Արամյան": "ԱՐԱՄՅԱՆ",
  "  ": "",
  "None": "",
  "Արամ  տիգրանյան ": "ՏԻԳՐԱՆՅԱՆ"
 },
 "is_person": {
  "Արամ Արամյան": true,
  "«Ա» ՍՊԸ": false,
  "Acme llc": false,
  "None": false,
  "": false,
  "ООО Ромашка": false
 },
 "norm": {
  "«ԿԱՊԻՏԱԼ & ԲԻԼԴ» ՍՊԸ": "ԿԱՊԻՏԱԼ ԲԻԼԴ",
  "Acme (Armenia) LLC": "ACME",
  "None": "",
  "Ա-Բ  ՓԲԸ": "Ա Բ"
 },
 "register_fields": [
  {},
  {},
  {
   "name": "ԿԱՊԻՏԱԼ",
   "status": "active",
   "address": "Երևան",
   "registered": "2012-02-19"
  },
  {
   "name": "ԱԲԳ",
   "status": "inactive",
   "address": null,
   "registered": null
  },
  {
   "name": "ԱԲԳ",
   "status": "inactive",
   "address": null,
   "registered": null
  },
  {
   "name": "ԱԲԳ\n",
   "status": "inactive",
   "address": null,
   "registered": null
  },
  {}
 ],
 "ownership": [
  {
   "label": "founder",
   "unconfirmed": true
  },
  {
   "label": "20.0%",
   "unconfirmed": true
  },
  {
   "label": "16.5%",
   "unconfirmed": true
  },
  {
   "label": "founder",
   "unconfirmed": true
  },
  {
   "label": "33.3333%",
   "evidence": "u",
   "current": true,
   "declared": "2024-01-01",
   "until": null
  },
  {
   "label": "100%",
   "evidence": "u",
   "current": false,
   "declared": "d",
   "until": "e"
  },
  {
   "label": "0.5%",
   "evidence": "u",
   "current": true,
   "declared": "d",
   "until": null
  },
  {
   "label": "founder",
   "evidence": "u",
   "current": true,
   "declared": "d",
   "until": null
  },
  {
   "label": "1.23457e+06%",
   "evidence": "u",
   "current": true,
   "declared": "d",
   "until": null
  },
  {
   "label": "1.234e-05%",
   "evidence": "u",
   "current": true,
   "declared": "d",
   "until": null
  }
 ],
 "datalex_search_url": [
  "https://datalex.am/?app=AppCaseSearch",
  "https://datalex.am/?app=AppCaseSearch&case_number=%D4%B5%D4%B4/1%202",
  "https://datalex.am/?app=AppCaseSearch"
 ],
 "notice_links": [
  {
   "title": "azdarar.am — T",
   "url": "u1",
   "note": "2024",
   "kind": "notice",
   "of": "T"
  },
  {
   "title": "azdarar.am — M",
   "url": "u3",
   "note": null,
   "kind": "notice",
   "of": "M"
  }
 ],
 "company_sources": [
  [
   {
    "title": "Company in the state register",
    "url": "https://e-register.moj.am/hy/search/companies?query=00144692",
    "kind": "register"
   }
  ],
  [
   {
    "title": "Company in the state register",
    "url": "https://r/1",
    "kind": "register"
   },
   {
    "title": "Latest beneficial-owner declaration",
    "url": "d1",
    "note": "x",
    "kind": "declaration_latest"
   },
   {
    "title": "azdarar.am — T",
    "url": "u1",
    "note": null,
    "kind": "notice",
    "of": "T"
   }
  ],
  [
   {
    "title": "Company in the state register",
    "url": "https://e-register.moj.am/hy/search/companies?query=5",
    "kind": "register"
   }
  ]
 ],
 "bankruptcy": [
  null,
  {
   "status": "self_declared",
   "basis": "the company is the claimant in a bankruptcy case against itself",
   "notice": null,
   "cases": [
    {
     "case_number": "ԵԴ/1/2023",
     "claimant": "«ԱԲԳ» ՍՊԸ",
     "respondent": "«ԱԲԳ» ՍՊԸ",
     "filed": "2023-01-01",
     "url": "https://datalex.am/?app=AppCaseSearch&case_id=77"
    },
    {
     "case_number": "ԵԴ/2",
     "claimant": "Այլ",
     "respondent": "ԱԲԳ ՍՊԸ",
     "filed": null,
     "url": "https://datalex.am/?app=AppCaseSearch&case_id=78"
    }
   ],
   "creditor_cases": [
    {
     "case_number": "ԵԴ/3",
     "claimant": "ԱԲԳ",
     "respondent": "Այլ",
     "filed": null,
     "url": null
    }
   ],
   "confirmed_by": null,
   "note": null,
   "sources": [
    {
     "title": "datalex.am — case ԵԴ/1/2023",
     "url": "https://datalex.am/?app=AppCaseSearch&case_id=77"
    },
    {
     "title": "datalex.am — case ԵԴ/2",
     "url": "https://datalex.am/?app=AppCaseSearch&case_id=78"
    },
    {
     "title": "datalex.am — search the party",
     "url": "https://datalex.am/?app=AppCaseSearch",
     "note": "type «ԱԲԳ» into the respondent field"
    }
   ]
  },
  {
   "status": "declared",
   "basis": "a bankruptcy case against the company, and the register no longer shows it as active",
   "notice": null,
   "cases": [
    {
     "case_number": "ԵԴ/2",
     "claimant": "Այլ",
     "respondent": "ԱԲԳ ՍՊԸ",
     "filed": null,
     "url": "https://datalex.am/?app=AppCaseSearch&case_id=78"
    }
   ],
   "creditor_cases": [
    {
     "case_number": "ԵԴ/3",
     "claimant": "ԱԲԳ",
     "respondent": "Այլ",
     "filed": null,
     "url": null
    }
   ],
   "confirmed_by": null,
   "note": null,
   "sources": [
    {
     "title": "datalex.am — case ԵԴ/2",
     "url": "https://datalex.am/?app=AppCaseSearch&case_id=78"
    },
    {
     "title": "datalex.am — search the party",
     "url": "https://datalex.am/?app=AppCaseSearch",
     "note": "type «ԱԲԳ» into the respondent field"
    }
   ]
  },
  {
   "status": "case",
   "basis": "a bankruptcy case against the company is pending; the register still shows it as active",
   "notice": null,
   "cases": [
    {
     "case_number": "ԵԴ/2",
     "claimant": "Այլ",
     "respondent": "ԱԲԳ ՍՊԸ",
     "filed": null,
     "url": "https://datalex.am/?app=AppCaseSearch&case_id=78"
    }
   ],
   "creditor_cases": [
    {
     "case_number": "ԵԴ/3",
     "claimant": "ԱԲԳ",
     "respondent": "Այլ",
     "filed": null,
     "url": null
    }
   ],
   "confirmed_by": null,
   "note": null,
   "sources": [
    {
     "title": "datalex.am — case ԵԴ/2",
     "url": "https://datalex.am/?app=AppCaseSearch&case_id=78"
    },
    {
     "title": "datalex.am — search the party",
     "url": "https://datalex.am/?app=AppCaseSearch",
     "note": "type «ԱԲԳ» into the respondent field"
    }
   ]
  },
  {
   "status": "declared",
   "basis": "hand",
   "notice": null,
   "cases": [
    {
     "case_number": "ԵԴ/2",
     "claimant": "Այլ",
     "respondent": "ԱԲԳ ՍՊԸ",
     "filed": null,
     "url": "https://datalex.am/?app=AppCaseSearch&case_id=78"
    }
   ],
   "creditor_cases": [
    {
     "case_number": "ԵԴ/3",
     "claimant": "ԱԲԳ",
     "respondent": "Այլ",
     "filed": null,
     "url": null
    }
   ],
   "confirmed_by": "https://s",
   "note": "hand",
   "sources": [
    {
     "title": "datalex.am — case ԵԴ/2",
     "url": "https://datalex.am/?app=AppCaseSearch&case_id=78"
    },
    {
     "title": "datalex.am — search the party",
     "url": "https://datalex.am/?app=AppCaseSearch",
     "note": "type «ԱԲԳ» into the respondent field"
    }
   ]
  },
  {
   "status": "case",
   "basis": "confirmed by hand against the source linked below",
   "notice": null,
   "cases": [],
   "creditor_cases": [],
   "confirmed_by": "https://s",
   "note": null,
   "sources": [
    {
     "title": "datalex.am — search the party",
     "url": "https://datalex.am/?app=AppCaseSearch",
     "note": "type «ԱԲԳ» into the respondent field"
    }
   ]
  },
  {
   "status": "declared",
   "basis": "azdarar.am notice: TT",
   "notice": {
    "title": "TT",
    "url": "https://n"
   },
   "cases": [
    {
     "case_number": "ԵԴ/2",
     "claimant": "Այլ",
     "respondent": "ԱԲԳ ՍՊԸ",
     "filed": null,
     "url": "https://datalex.am/?app=AppCaseSearch&case_id=78"
    }
   ],
   "creditor_cases": [
    {
     "case_number": "ԵԴ/3",
     "claimant": "ԱԲԳ",
     "respondent": "Այլ",
     "filed": null,
     "url": null
    }
   ],
   "confirmed_by": "https://n",
   "note": null,
   "sources": [
    {
     "title": "datalex.am — case ԵԴ/2",
     "url": "https://datalex.am/?app=AppCaseSearch&case_id=78"
    },
    {
     "title": "datalex.am — search the party",
     "url": "https://datalex.am/?app=AppCaseSearch",
     "note": "type «ԱԲԳ» into the respondent field"
    },
    {
     "title": "azdarar.am — TT",
     "url": "https://n",
     "note": "p",
     "kind": "notice",
     "of": "TT"
    }
   ]
  },
  null
 ],
 "pick": [
  {
   "name": "ԱԲԳ",
   "tax_id": "2",
   "nace": "41.20",
   "status": "active",
   "ambiguous": [
    "1",
    "3"
   ]
  },
  null,
  null,
  {
   "name": "ԱԲԳ",
   "tax_id": "2",
   "status": "active",
   "ambiguous": [
    "1"
   ]
  }
 ],
 "graph": [
  {
   "source": "a",
   "target": "b",
   "kind": "k",
   "label": "L",
   "evidence": "https://e-register.moj.am/hy/search/companies?query=00144692"
  },
  {
   "source": "a",
   "target": "b",
   "kind": "k",
   "label": "M",
   "evidence": null
  },
  {
   "source": "b",
   "target": "a",
   "kind": "k",
   "evidence": null
  }
 ]
};

const H = EXPECTED_HELPERS;
const keyed = <T>(xs: (string | null)[], f: (x: string | null) => T, none = "null") => Object.fromEntries(xs.map((x) => [x === null ? none : x, f(x)]));

test("norm, norm_address, display_name, surname and is_person match Python", () => {
  assert.deepEqual(keyed(["«ԿԱՊԻՏԱԼ & ԲԻԼԴ» ՍՊԸ", "Acme (Armenia) LLC", null, "Ա-Բ  ՓԲԸ"], C.norm, "None"), H["norm"]);
  assert.deepEqual(
    keyed(["ԵՐԵՎԱՆ ՔԱՆԱՔԵՌ-ԶԵՅԹՈՒՆ ԴՐՈՅԻ Փ. 13/1", "Վ. Սարգսյան փող. 5, բն. 12", "ԳՅՈՒՄՐԻ, Ն. Արեշ 3 շենք", "Yerevan, Abovyan str. 4", null, "  ",
      "ԿՈՏԱՅՔ ՄԱՐԶ, ԱԲՈՎՅԱՆ Գ. Պողոտա 2"], C.normAddress), H["norm_address"]);
  assert.deepEqual(keyed(["ԳՐԻԳՈՐ ՏԻԳՐԱՆՅԱՆ", "Գրիգոր Տիգրանյան", "  ARAM  X-Y ", null, "ԱՐԱՄ Մ."], C.displayName), H["display_name"]);
  assert.deepEqual(keyed(["Արամ Արամյան", "  ", null, "Արամ  տիգրանյան "], C.surname, "None"), H["surname"]);
  assert.deepEqual(keyed(["Արամ Արամյան", "«Ա» ՍՊԸ", "Acme llc", null, "", "ООО Ромашка"], C.isPerson, "None"), H["is_person"]);
});

test("register_fields keeps the quoted name, drops a trailing legal form and reads the date", () => {
  const inputs = [null, { error: "x" }, { name: "«ԿԱՊԻՏԱԼ» ՍՊԸ", active: true, address: "Երևան", registered: "19/02/2012" },
    { name: "ԱԲԳ ՍՊԸ", active: false, registered: "bad" }, { name: "ԱԲԳ Ս/Կ" }, { name: "ԱԲԳ ՍՊԸ\n" }, { name: "" }];
  assert.deepEqual(inputs.map(C.registerFields), H["register_fields"]);
});

test("ownership writes shares like Python's {:g} and marks the mirror's share unconfirmed", () => {
  const own = (share: number | null, current = true) => ({ share, declaration: "u", current, declared: "d", until: null });
  const got = [C.ownership(null, null), C.ownership(null, 20), C.ownership(null, 16.5), C.ownership(null, 0),
    C.ownership({ ...own(33.3333333), declared: "2024-01-01" }), C.ownership({ ...own(100, false), until: "e" }), C.ownership(own(0.5)),
    C.ownership(own(null)), C.ownership(own(1234567)), C.ownership(own(0.00001234))];
  assert.deepEqual(got, H["ownership"]);
  assert.deepEqual(got.map((o) => o["label"]), ["founder", "20.0%", "16.5%", "founder", "33.3333%", "100%", "0.5%", "founder", "1.23457e+06%", "1.234e-05%"]);
});

test("formatG follows %g", () => {
  assert.deepEqual([100, 33.3333333, 0.5, 1234567, 0.00001234, 123456, 0.0001, 1e21, 5e-7].map(C.formatG),
    ["100", "33.3333", "0.5", "1.23457e+06", "1.234e-05", "123456", "0.0001", "1e+21", "5e-07"]);
});

test("datalex_search_url, notice_links and company_sources", () => {
  assert.deepEqual([C.datalexSearchUrl(), C.datalexSearchUrl("ԵԴ/1 2"), C.datalexSearchUrl("")], H["datalex_search_url"]);
  assert.deepEqual(C.noticeLinks({ notices: [{ title: "T", url: "u1", published: "2024" }, { title: "N", url: null }, { title: "M", url: "u3" }] }), H["notice_links"]);
  assert.deepEqual([
    C.companySources("00144692", null, null),
    C.companySources("00144692", { url: "https://r/1", declarations: [{ url: "d0", owners: [] }, { url: "d1", owners: [1], approved: "x" }] }, { notices: [{ title: "T", url: "u1" }] }),
    C.companySources("5", { error: "e", url: "z" }, null)], H["company_sources"]);
});

const cases = [{ case_number: "ԵԴ/1/2023", claimant: "«ԱԲԳ» ՍՊԸ", respondent: "«ԱԲԳ» ՍՊԸ", filed: "2023-01-01", case_id: 77 },
  { case_number: "ԵԴ/2", claimant: "Այլ", respondent: "ԱԲԳ ՍՊԸ", case_id: 78 },
  { case_number: "ԵԴ/3", claimant: "ԱԲԳ", respondent: "Այլ", filed: "" }];
const company = { name: "ԱԲԳ", aliases: ["Brand"], tax_id: "1", status: "inactive" };

test("bankruptcy_status: own, against, creditor cases, hand fixes and an official notice", () => {
  const got = [
    C.bankruptcyStatus(company, [], {}), C.bankruptcyStatus(company, cases, {}), C.bankruptcyStatus(company, cases.slice(1), {}),
    C.bankruptcyStatus({ ...company, status: "active" }, cases.slice(1), {}),
    C.bankruptcyStatus(company, cases.slice(1), { "1": { status: "declared", source_url: "https://s", note: "hand" } }),
    C.bankruptcyStatus(company, [], { "1": { status: "case", source_url: "https://s" } }),
    C.bankruptcyStatus(company, cases.slice(1), {}, { verdict: { status: "declared", notice: { title: "TT", url: "https://n" } }, notices: [{ title: "TT", url: "https://n", published: "p" }] }),
    C.bankruptcyStatus({ tax_id: null, name: null }, cases, {})];
  assert.deepEqual(got, H["bankruptcy"]);
  assert.equal(got[0], null);
  assert.equal(got[1]!["status"], "self_declared");
  assert.equal(got[3]!["status"], "case");
});

test("pick prefers construction activity, then an active company, and lists the other exact matches", () => {
  const hits = [{ name: "«ԱԲԳ» ՍՊԸ", tax_id: "1", nace: "62", status: "inactive" }, { name: "ԱԲԳ", tax_id: "2", nace: "41.20", status: "active" },
    { name: "ԱԲԳ ՍՊԸ", tax_id: "3", nace: "41.2", status: "inactive" }];
  const want = C.norm("ԱԲԳ");
  assert.deepEqual([C.pick(hits, want), C.pick([{ name: "ԴԵ", tax_id: "1" }], want), C.pick([], "X"),
    C.pick([{ name: "ԱԲԳ", tax_id: "1", status: "inactive" }, { name: "ԱԲԳ", tax_id: "2", status: "active" }], want)], H["pick"]);
});

test("an edge is kept once, only between known nodes, and its evidence is made public", () => {
  const g = new C.Graph();
  g.nodes.set("a", {});
  g.nodes.set("b", {});
  g.edge("a", "b", "k", { label: "L", evidence: "https://karg.am/company/00144692?lang=hy" });
  g.edge("a", "b", "k", { label: "L" });
  g.edge("a", "b", "k", { label: "M", evidence: "https://karg.am/founder/x" });
  g.edge("a", "a", "k");
  g.edge("a", "z", "k");
  g.edge("b", "a", "k", { evidence: null });
  assert.deepEqual(g.edges, H["graph"]);
});

test("parseOrdered keeps the file's key order for the crawl's id-keyed objects", () => {
  const raw = C.parseOrdered('{"generated":"d","companies":{"2":{"a":1},"00000001":{"b":[1,{"c":null}]},"1":{}},"x":{"2":1,"1":2},"people":{}}');
  assert.deepEqual([...raw["companies"].keys()], ["2", "00000001", "1"]);
  assert.deepEqual(raw["companies"].get("00000001"), { b: [1, { c: null }] });
  assert.ok(raw["people"] instanceof Map);
  assert.deepEqual(raw["x"], { "1": 2, "2": 1 });
  assert.equal(raw["generated"], "d");
});

// "12345" is an integer-like key: a JS object would list it first, the crawl file (and Python) keep it fifth
const COMPANY_ORDER = ["00000001", "00000002", "00000003", "00000004", "12345", "00000005"];

function useFixture(t: import("node:test").TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "connections-"));
  const files: Record<string, keyof typeof C.paths> = { projects: "projects", raw: "raw", manual: "manual", notices: "notices", register: "register", family: "family" };
  const saved = { ...C.paths };
  for (const [name, key] of Object.entries(files)) {
    C.paths[key] = join(dir, `${name}.json`);
    writeFileSync(C.paths[key], pyDumps(name === "raw" ? { ...FIXTURE["raw"], companies: new Map(COMPANY_ORDER.map((k) => [k, FIXTURE["raw"]["companies"][k]])) } : FIXTURE[name], { ensureAscii: false }));
  }
  C.paths.out = join(dir, "out.json");
  const now = clock.now;
  clock.now = () => new Date(2026, 10, 8);
  t.mock.method(console, "error", () => undefined);
  t.after(() => {
    Object.assign(C.paths, saved);
    clock.now = now;
  });
  return dir;
}

test("developers() groups the dataset by developer group, skips unknown ones and counts projects", (t) => {
  useFixture(t);
  const devs = C.developers();
  assert.deepEqual(devs.map((d) => [d["group"], d["projects"], d["slug"]]), [["Alpha Build", 2, "alpha"], ["Gamma", 1, null]]);
  const alpha = devs[0]!;
  assert.deepEqual(alpha["names"], ["Alpha", "Ալֆա"]);
  assert.deepEqual([alpha["grade"], alpha["score"], alpha["role"]], ["B", 70.5, "developer"]);
  assert.deepEqual(alpha["verify_links"], [{ url: "https://v/1" }]);
  assert.deepEqual(alpha["cases"], [{ case_number: "ԵԴ/1" }]);
  assert.deepEqual(alpha["entities"], [{ name_hy: "x" }]);
  assert.deepEqual(alpha["court"], { respondent_by_individuals: 3 });
});

test("build() reproduces the graph scraper/connections.py makes from the same inputs, byte for byte in format", (t) => {
  useFixture(t);
  const meta = C.build();
  const text = readFileSync(C.paths.out, "utf8");
  assert.deepEqual(JSON.parse(text), EXPECTED_GRAPH);
  assert.equal(text.endsWith("\n"), false);
  assert.ok(text.startsWith('{"meta": {"generated": "2026-11-08", "crawled": "2026-09-21", '));
  assert.deepEqual(meta, EXPECTED_GRAPH["meta"]);
  // companies keep the crawl's order even for an integer-like tax id
  assert.deepEqual(EXPECTED_GRAPH["nodes"].filter((n: any) => n.type === "company").map((n: any) => n.tax_id).slice(-2), ["12345", "00000005"]);
});

test("a dropped company and an error record leave no node; hand fixes override only registry fields", (t) => {
  useFixture(t);
  C.build();
  const nodes = JSON.parse(readFileSync(C.paths.out, "utf8")).nodes as Record<string, any>[];
  assert.equal(nodes.some((n) => n["id"] === "co:00000004"), false);
  const beta = nodes.find((n) => n["id"] === "co:00000002")!;
  assert.equal(beta["label"], "Բետա Fixed");
  assert.equal(beta["form"], "ՍՊԸ");
  assert.equal(beta["bankruptcy"]["status"], "case");
  assert.equal(beta["bankruptcy"]["confirmed_by"], "https://src");
});

test("status() summarises the crawl and says so when there is none", (t) => {
  useFixture(t);
  const lines: string[] = [];
  t.mock.method(console, "log", (s: string) => lines.push(s));
  C.status();
  const s = JSON.parse(lines[0]!);
  assert.deepEqual(s, { crawled: "2026-09-21", developers: 2, entities: 5, resolved: { tax_id: 3, name: 1, unresolved: 1 }, companies: 6, people: 5,
    companies_with_bankruptcy_cases: 3 });
  C.paths.raw = join(tmpdir(), "does-not-exist.json");
  C.status();
  assert.equal(lines.length, 1);
});

const PAGES: Record<string, string> = {
  "https://karg.am/search?q=%D4%B1%D4%B2%D4%B3%D4%B4": `<a class="k-row" href="/company/00000009?lang=hy"><strong>ԱԲԳԴ</strong><small>Գործող · ՍՊԸ · ԵՐԵՎԱՆ · 41.20</small></a>
<a class="k-row" href="/company/00000010?lang=hy"><strong>ԱԲԳԴ ՍՊԸ</strong><small>Չգործող · ՍՊԸ · ԵՐԵՎԱՆ · 62</small></a>`,
  "https://karg.am/company/00000009?lang=hy": `<h1>ԱԲԳ</h1><dl class="k-facts"><dt>Կարգավիճակ</dt><dd>Գործող</dd></dl>
<!-- Founders --><section><div class="k-founder-card"><a href="/founder/aaa111">Արամ Արամյան</a><div class="k-fn-val">50</div></div></div></section>`,
  "https://karg.am/founder/aaa111?lang=hy": `<h1>Արամ Արամյան</h1>
<a href="/company/00000009?lang=hy"><strong>ԱԲԳ</strong><small>Գործող</small><span>Հիմնադիր (50%)</span></a>
<a href="/company/00000011?lang=hy"><strong>Այլ</strong><small>Գործող</small><small>Երևան · 01/01/2020</small><span>Հիմնադիր (10%)</span></a>`,
};

test("crawl resolves entities, follows founders and writes the raw file in order", async (t) => {
  useFixture(t);
  const fx = JSON.parse(JSON.stringify(FIXTURE["projects"]));
  fx.projects = [{ id: "p1", developer_group: "Dev", developer_slug: "dev", developer: "Dev", developer_rep: { research: {
    legal_entities: [{ name_hy: "ԱԲԳԴ" }, { name_hy: "Ա", name_en: null }, { name_hy: "Ունի", tax_id: "00000009" }] } } }];
  writeFileSync(C.paths.projects, JSON.stringify(fx));
  t.mock.method(fetch.client, "request", async (url: string) => {
    const page = PAGES[url];
    if (page === undefined) throw new fetch.HTTPError(url, 403);
    return page;
  });
  karg.paths.cacheDir = mkdtempSync(join(tmpdir(), "karg-"));
  const raw = await C.crawl({ workers: 2, skipDatalex: true });
  const written = JSON.parse(readFileSync(C.paths.raw, "utf8"));
  assert.deepEqual(written["developers"][0]["resolved"].map((r: any) => [r.tax_id, r.match]), [["00000009", "name"], [null, null], ["00000009", "tax_id"]]);
  assert.deepEqual(written["developers"][0]["resolved"][0]["ambiguous"], ["00000010"]);
  assert.match(written["developers"][0]["resolved"][1]["search_url"], /^https:\/\/karg\.am\/search\?q=/);
  assert.deepEqual([...raw["companies"].keys()], ["00000009", "00000011"]);
  assert.equal(written["companies"]["00000011"]["partial"], true);
  assert.deepEqual(Object.keys(written["people"]), ["aaa111"]);
  assert.equal(written["generated"], "2026-11-08");
});
