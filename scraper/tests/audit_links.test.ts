import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as A from "../audit_links.ts";
import { clock } from "../pycompat.ts";

// The expected values below were produced by running scraper/audit_links.py on the same inputs, so they
// pin the port to the Python behaviour. The live fetch is stubbed through globalThis.fetch: no network.

const FX: Record<string, any> = {
 "projects": {
  "projects": [
   {
    "id": "p1",
    "title": "Nor Avan Complex",
    "address": "Komitas 12, Yerevan",
    "developer": "Acme Group",
    "developer_group": "Acme Group",
    "source_url": "https://src.am/p/1",
    "sources": [
     {
      "url": "https://src.am/p/1"
     },
     {
      "url": "https://src2.am/x"
     },
     {
      "title": "no url"
     }
    ],
    "website": "https://acme.am/",
    "developer_website": "https://acme.am/",
    "social": {
     "facebook": "https://facebook.com/acme",
     "x": null
    },
    "videos": [
     "https://www.youtube.com/watch?v=abcdefghijk",
     "https://cdn.am/clip.mp4"
    ],
    "images": [
     "https://img.am/1.jpg"
    ],
    "price_verification": {
     "evidence_url": "https://ev.am/price"
    },
    "location_check": null,
    "developer_rep": {
     "research": {
      "legal_entities": [
       {
        "tax_id": "00144692",
        "name_hy": "«ԱԿՄԵ» ՍՊԸ",
        "name_en": "Acme LLC",
        "registry_url": "https://e-register.moj.am/hy/search/companies?query=00144692",
        "source_url": "https://reg.am/1"
       }
      ],
      "notable_cases": [
       {
        "url": "https://datalex.am/?app=AppCaseSearch&case_id=501",
        "case_number": "ԵԴ/501/2023"
       },
       {
        "url": "https://datalex.am/?app=AppCaseSearch&case_id=502",
        "case_number": "ԵԴ/502/2023"
       },
       {
        "url": "https://datalex.am/?app=AppCaseSearch&case_id=",
        "case_number": "ԵԴ/503"
       }
      ],
      "news_issues": [
       {
        "url": "https://news.am/a",
        "title": "Acme delays handover"
       }
      ],
      "positives": [
       {
        "url": "https://google.com/search?q=x",
        "title": "skip"
       }
      ],
      "verify_links": [
       {
        "url": "https://verify.am/1"
       }
      ]
     }
    }
   },
   {
    "id": "p2",
    "source_url": "https://src.am/p/2",
    "website": "ftp://nope",
    "images": [],
    "videos": null
   }
  ]
 },
 "connections": {
  "meta": {
   "sources": [
    {
     "url": "https://meta.am/1"
    }
   ]
  },
  "nodes": [
   {
    "label": "Acme",
    "tax_id": "00144692",
    "sources": [
     {
      "url": "https://reg.am/1"
     }
    ],
    "cases": [
     {
      "url": "https://datalex.am/?x=1&case_id=777",
      "case_number": "ԵԴ/777"
     }
    ],
    "bankruptcy": {
     "cases": [
      {
       "url": "https://datalex.am/?case_id=778",
       "case_number": "ԵԴ/778"
      }
     ],
     "sources": [
      {
       "url": "https://bank.am/s"
      }
     ],
     "notice": {
      "url": "https://azdarar.am/n1"
     },
     "confirmed_by": "https://conf.am/1"
    }
   },
   {
    "label": null
   }
  ],
  "edges": [
   {
    "evidence": "https://decl.am/d1",
    "kind": "founder"
   },
   {
    "evidence": null
   }
  ]
 },
 "raw": {
  "bankruptcy": {
   "x": [
    {
     "case_number": "ԵԴ/777",
     "case_id": 777
    },
    {
     "case_number": "ԵԴ/778",
     "case_id": 999
    },
    {
     "case_number": null,
     "case_id": 1
    }
   ]
  }
 },
 "register": {
  "1": {
   "url": "https://reg.am/1",
   "declarations": [
    {
     "url": "https://decl.am/d1",
     "owners": [
      1
     ]
    },
    {
     "url": "https://decl.am/d0",
     "owners": []
    }
   ]
  },
  "2": {}
 },
 "notices": {
  "1": {
   "notices": [
    {
     "url": "https://azdarar.am/n1"
    },
    {
     "url": null
    }
   ]
  },
  "2": {}
 },
 "link_status": {
  "generated": "x",
  "links": {
   "https://a/": "ok",
   "https://b/": "gone:404:2026-10-01",
   "https://c/": "changed:mismatch:2026-10-02T10:00:00",
   "https://d/": "unverified:x:y:z",
   "https://e/": "gone"
  }
 },
 "cache": {
  "https://src.am/p/1": {
   "verdict": "ok",
   "status": 200,
   "content": "match",
   "checked": "2026-10-01"
  },
  "https://src2.am/x": {
   "verdict": "ok",
   "status": 200,
   "content": "mismatch",
   "checked": "2026-10-01"
  },
  "https://acme.am/": {
   "verdict": "ok",
   "status": 200,
   "page": "redirected_home",
   "checked": "2026-10-01"
  },
  "https://facebook.com/acme": {
   "verdict": "blocked",
   "status": 403,
   "checked": "2026-10-01"
  },
  "https://www.youtube.com/watch?v=abcdefghijk": {
   "verdict": "not_embeddable",
   "status": 401
  },
  "https://cdn.am/clip.mp4": {
   "verdict": "error",
   "status": 500,
   "browser": {
    "verdict": "ok",
    "checked": "2026-11-02T08:00"
   }
  },
  "https://ev.am/price": {
   "verdict": "missing",
   "status": 404,
   "checked": "2026-10-03"
  },
  "https://reg.am/1": {
   "verdict": "ok",
   "content": "weak"
  },
  "https://news.am/a": {
   "verdict": "ok",
   "content": "mismatch",
   "checked": "2026-10-05"
  },
  "https://verify.am/1": {
   "verdict": "ok",
   "content": "js_rendered",
   "browser": {
    "verdict": "ok",
    "content": "match",
    "checked": "2026-11-01"
   }
  },
  "https://bank.am/s": {
   "verdict": "dns",
   "error": "x",
   "checked": "2026-10-06"
  },
  "https://decl.am/d1": {
   "verdict": "unreachable"
  },
  "https://azdarar.am/n1": {
   "verdict": "ok",
   "page": "parked_or_placeholder"
  },
  "https://meta.am/1": {
   "verdict": "ok",
   "content": "mismatch"
  },
  "https://conf.am/1": {
   "browser": {
    "verdict": "captcha",
    "checked": "2026-11-01"
   },
   "verdict": "ok"
  },
  "https://src.am/p/2": {
   "verdict": "ok",
   "status": 200,
   "content": "mismatch",
   "checked": "2026-10-09"
  },
  "https://img.am/1.jpg": {
   "verdict": "not_image",
   "checked": "2026-10-09"
  }
 }
};
const EXP: Record<string, any> = {
 "entries": {
  "https://src.am/p/1": {
   "kinds": [
    "source"
   ],
   "projects": [
    "p1"
   ],
   "expect": [],
   "who": [],
   "soft": false
  },
  "https://src2.am/x": {
   "kinds": [
    "source"
   ],
   "projects": [
    "p1"
   ],
   "expect": [],
   "who": [],
   "soft": false
  },
  "https://acme.am/": {
   "kinds": [
    "website"
   ],
   "projects": [
    "p1"
   ],
   "expect": [],
   "who": [],
   "soft": false
  },
  "https://facebook.com/acme": {
   "kinds": [
    "social"
   ],
   "projects": [
    "p1"
   ],
   "expect": [],
   "who": [],
   "soft": false
  },
  "https://www.youtube.com/watch?v=abcdefghijk": {
   "kinds": [
    "video"
   ],
   "projects": [
    "p1"
   ],
   "expect": [],
   "who": [],
   "soft": false
  },
  "https://cdn.am/clip.mp4": {
   "kinds": [
    "video"
   ],
   "projects": [
    "p1"
   ],
   "expect": [],
   "who": [],
   "soft": false
  },
  "https://img.am/1.jpg": {
   "kinds": [
    "image"
   ],
   "projects": [
    "p1"
   ],
   "expect": [],
   "who": [],
   "soft": false
  },
  "https://ev.am/price": {
   "kinds": [
    "evidence"
   ],
   "projects": [
    "p1"
   ],
   "expect": [],
   "who": [],
   "soft": false
  },
  "https://e-register.moj.am/hy/search/companies?query=00144692": {
   "kinds": [
    "evidence"
   ],
   "projects": [],
   "expect": [
    "00144692",
    "Acme LLC",
    "«ԱԿՄԵ» ՍՊԸ"
   ],
   "who": [
    "Acme Group"
   ],
   "soft": false
  },
  "https://reg.am/1": {
   "kinds": [
    "evidence"
   ],
   "projects": [],
   "expect": [
    "00144692",
    "Acme",
    "Acme LLC",
    "«ԱԿՄԵ» ՍՊԸ"
   ],
   "who": [
    "Acme",
    "Acme Group"
   ],
   "soft": false
  },
  "https://datalex.am/?app=AppCaseSearch&case_id=501": {
   "kinds": [
    "evidence"
   ],
   "projects": [],
   "expect": [
    "ԵԴ/501/2023"
   ],
   "who": [
    "Acme Group"
   ],
   "soft": false
  },
  "https://datalex.am/?app=AppCaseSearch&case_id=502": {
   "kinds": [
    "evidence"
   ],
   "projects": [],
   "expect": [
    "ԵԴ/502/2023"
   ],
   "who": [
    "Acme Group"
   ],
   "soft": false
  },
  "https://datalex.am/?app=AppCaseSearch&case_id=": {
   "kinds": [
    "evidence"
   ],
   "projects": [],
   "expect": [
    "ԵԴ/503"
   ],
   "who": [
    "Acme Group"
   ],
   "soft": false
  },
  "https://news.am/a": {
   "kinds": [
    "evidence"
   ],
   "projects": [],
   "expect": [
    "Acme Group",
    "Acme LLC",
    "Acme delays handover",
    "«ԱԿՄԵ» ՍՊԸ"
   ],
   "who": [
    "Acme Group"
   ],
   "soft": true
  },
  "https://verify.am/1": {
   "kinds": [
    "evidence"
   ],
   "projects": [],
   "expect": [],
   "who": [
    "Acme Group"
   ],
   "soft": false
  },
  "https://src.am/p/2": {
   "kinds": [
    "source"
   ],
   "projects": [
    "p2"
   ],
   "expect": [],
   "who": [],
   "soft": false
  },
  "https://datalex.am/?x=1&case_id=777": {
   "kinds": [
    "evidence"
   ],
   "projects": [],
   "expect": [
    "ԵԴ/777"
   ],
   "who": [
    "Acme"
   ],
   "soft": false
  },
  "https://datalex.am/?case_id=778": {
   "kinds": [
    "evidence"
   ],
   "projects": [],
   "expect": [
    "ԵԴ/778"
   ],
   "who": [
    "Acme"
   ],
   "soft": false
  },
  "https://bank.am/s": {
   "kinds": [
    "evidence"
   ],
   "projects": [],
   "expect": [
    "00144692",
    "Acme"
   ],
   "who": [
    "Acme"
   ],
   "soft": false
  },
  "https://azdarar.am/n1": {
   "kinds": [
    "evidence"
   ],
   "projects": [],
   "expect": [
    "00144692",
    "Acme"
   ],
   "who": [
    "Acme"
   ],
   "soft": false
  },
  "https://conf.am/1": {
   "kinds": [
    "evidence"
   ],
   "projects": [],
   "expect": [
    "00144692",
    "Acme"
   ],
   "who": [
    "Acme"
   ],
   "soft": false
  },
  "https://decl.am/d1": {
   "kinds": [
    "evidence"
   ],
   "projects": [],
   "expect": [],
   "who": [
    "founder"
   ],
   "soft": false
  },
  "https://meta.am/1": {
   "kinds": [
    "evidence"
   ],
   "projects": [],
   "expect": [],
   "who": [
    "meta"
   ],
   "soft": false
  }
 },
 "court": {
  "https://datalex.am/?app=AppCaseSearch&case_id=501": false,
  "https://datalex.am/?app=AppCaseSearch&case_id=502": false,
  "https://datalex.am/?x=1&case_id=777": true,
  "https://datalex.am/?case_id=778": false
 },
 "crawled": [
  "https://azdarar.am/n1",
  "https://decl.am/d1",
  "https://reg.am/1"
 ],
 "links": {
  "https://src.am/p/1": "ok",
  "https://src2.am/x": "changed:mismatch:2026-10-01",
  "https://acme.am/": "changed:home:2026-10-01",
  "https://facebook.com/acme": "unverified:blocked:2026-10-01",
  "https://www.youtube.com/watch?v=abcdefghijk": "changed:noembed:",
  "https://cdn.am/clip.mp4": "ok",
  "https://ev.am/price": "gone:404:2026-10-03",
  "https://e-register.moj.am/hy/search/companies?query=00144692": "unverified:unchecked:",
  "https://reg.am/1": "ok",
  "https://datalex.am/?app=AppCaseSearch&case_id=501": "changed:mismatch:",
  "https://datalex.am/?app=AppCaseSearch&case_id=502": "changed:mismatch:",
  "https://datalex.am/?app=AppCaseSearch&case_id=": "unverified:unchecked:",
  "https://news.am/a": "changed:mismatch:2026-10-05",
  "https://verify.am/1": "ok",
  "https://src.am/p/2": "changed:mismatch:2026-10-09",
  "https://datalex.am/?x=1&case_id=777": "ok",
  "https://datalex.am/?case_id=778": "changed:mismatch:",
  "https://bank.am/s": "gone:dns:2026-10-06",
  "https://azdarar.am/n1": "ok",
  "https://conf.am/1": "unverified:captcha:2026-11-01",
  "https://decl.am/d1": "ok",
  "https://meta.am/1": "changed:mismatch:"
 },
 "bytes_after_generated": ":{\"https://src.am/p/1\":\"ok\",\"https://src2.am/x\":\"changed:mismatch:2026-10-01\",\"https://acme.am/\":\"changed:home:2026-10-01\",\"https://facebook.com/acme\":\"unverified:blocked:2026-10-01\",\"https://www.youtube.com/watch?v=abcdefghijk\":\"changed:noembed:\",\"https://cdn.am/clip.mp4\":\"ok\",\"https://ev.am/price\":\"gone:404:2026-10-03\",\"https://e-register.moj.am/hy/search/companies?query=00144692\":\"unverified:unchecked:\",\"https://reg.am/1\":\"ok\",\"https://datalex.am/?app=AppCaseSearch&case_id=501\":\"changed:mismatch:\",\"https://datalex.am/?app=AppCaseSearch&case_id=502\":\"changed:mismatch:\",\"https://datalex.am/?app=AppCaseSearch&case_id=\":\"unverified:unchecked:\",\"https://news.am/a\":\"changed:mismatch:2026-10-05\",\"https://verify.am/1\":\"ok\",\"https://src.am/p/2\":\"changed:mismatch:2026-10-09\",\"https://datalex.am/?x=1&case_id=777\":\"ok\",\"https://datalex.am/?case_id=778\":\"changed:mismatch:\",\"https://bank.am/s\":\"gone:dns:2026-10-06\",\"https://azdarar.am/n1\":\"ok\",\"https://conf.am/1\":\"unverified:captcha:2026-11-01\",\"https://decl.am/d1\":\"ok\",\"https://meta.am/1\":\"changed:mismatch:\"}}",
 "read_status": {
  "https://a/": [
   "ok",
   "",
   ""
  ],
  "https://b/": [
   "gone",
   "404",
   "2026-10-01"
  ],
  "https://c/": [
   "changed",
   "mismatch",
   "2026-10-02T10:00:00"
  ],
  "https://d/": [
   "unverified",
   "x",
   "y:z"
  ],
  "https://e/": [
   "gone",
   "",
   ""
  ]
 },
 "status_of_browser": [
  [
   {
    "verdict": "ok",
    "page": "redirected_home",
    "browser": {}
   },
   "https://a.am/",
   [
    "changed",
    "home"
   ]
  ],
  [
   {
    "verdict": "ok",
    "page": "redirected_home",
    "browser": {
     "verdict": "ok"
    }
   },
   "https://a.am/",
   [
    "ok",
    ""
   ]
  ],
  [
   {
    "verdict": "ok",
    "page": "redirected_home",
    "browser": {
     "verdict": "ok",
     "content": "match"
    }
   },
   "https://a.am/",
   [
    "ok",
    ""
   ]
  ],
  [
   {
    "verdict": "ok",
    "page": "redirected_home",
    "browser": {
     "verdict": "captcha"
    }
   },
   "https://a.am/",
   [
    "unverified",
    "captcha"
   ]
  ],
  [
   {
    "verdict": "ok",
    "page": "redirected_home",
    "browser": {
     "content": "mismatch"
    }
   },
   "https://a.am/",
   [
    "changed",
    "mismatch"
   ]
  ]
 ],
 "expect_verdict": [
  [
   [
    "00144692"
   ],
   {
    "content": "match",
    "matched_on": "00144692"
   }
  ],
  [
   [
    "ԵԴ/501/2023"
   ],
   {
    "content": "match",
    "matched_on": "ԵԴ/501/2023"
   }
  ],
  [
   [
    "ԱՍՌ"
   ],
   {
    "content": "match",
    "matched_on": "ԱՍՌ"
   }
  ],
  [
   [
    "ԱՍ"
   ],
   {
    "content": "mismatch",
    "expected": [
     "ԱՍ"
    ]
   }
  ],
  [
   [
    "ՍՌ"
   ],
   {
    "content": "mismatch",
    "expected": [
     "ՍՌ"
    ]
   }
  ],
  [
   [
    "team ԱՍ"
   ],
   {
    "content": "match",
    "matched_on": "team ԱՍ"
   }
  ],
  [
   [
    "Acme Nor Avan Residential",
    "zzz"
   ],
   {
    "content": "mismatch",
    "expected": [
     "Acme Nor Avan Residential",
     "zzz"
    ]
   }
  ],
  [
   [
    "Nor Avan Complex Residential"
   ],
   {
    "content": "mismatch",
    "expected": [
     "Nor Avan Complex Residential"
    ]
   }
  ],
  [
   [
    "",
    "a"
   ],
   {
    "content": "mismatch",
    "expected": [
     "",
     "a"
    ]
   }
  ],
  [
   [
    "x.y"
   ],
   {
    "content": "mismatch",
    "expected": [
     "x.y"
    ]
   }
  ],
  [
   [
    "another one",
    "completely different words here"
   ],
   {
    "content": "mismatch",
    "expected": [
     "another one",
     "completely different words here"
    ]
   }
  ],
  [
   [
    "ԱԿՄԵ ՍՊԸ"
   ],
   {
    "content": "match",
    "matched_on": "ԱԿՄԵ ՍՊԸ"
   }
  ],
  [
   [
    "zz1",
    "zz2",
    "zz3",
    "zz4",
    "zz5"
   ],
   {
    "content": "mismatch",
    "expected": [
     "zz1",
     "zz2",
     "zz3",
     "zz4"
    ]
   }
  ]
 ],
 "judge": [
  [
   "https://a.am/x",
   "https://a.am/x",
   "<title>Nor Avan Complex</title> lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet",
   {
    "kinds": [
     "source"
    ],
    "projects": {
     "p1": {
      "id": "p1",
      "title": "Nor Avan Complex",
      "address": "Komitas 12, Yerevan",
      "developer": "Acme Group",
      "developer_group": "Acme Group",
      "source_url": "https://src.am/p/1",
      "sources": [
       {
        "url": "https://src.am/p/1"
       },
       {
        "url": "https://src2.am/x"
       },
       {
        "title": "no url"
       }
      ],
      "website": "https://acme.am/",
      "developer_website": "https://acme.am/",
      "social": {
       "facebook": "https://facebook.com/acme",
       "x": null
      },
      "videos": [
       "https://www.youtube.com/watch?v=abcdefghijk",
       "https://cdn.am/clip.mp4"
      ],
      "images": [
       "https://img.am/1.jpg"
      ],
      "price_verification": {
       "evidence_url": "https://ev.am/price"
      },
      "location_check": null,
      "developer_rep": {
       "research": {
        "legal_entities": [
         {
          "tax_id": "00144692",
          "name_hy": "«ԱԿՄԵ» ՍՊԸ",
          "name_en": "Acme LLC",
          "registry_url": "https://e-register.moj.am/hy/search/companies?query=00144692",
          "source_url": "https://reg.am/1"
         }
        ],
        "notable_cases": [
         {
          "url": "https://datalex.am/?app=AppCaseSearch&case_id=501",
          "case_number": "ԵԴ/501/2023"
         },
         {
          "url": "https://datalex.am/?app=AppCaseSearch&case_id=502",
          "case_number": "ԵԴ/502/2023"
         },
         {
          "url": "https://datalex.am/?app=AppCaseSearch&case_id=",
          "case_number": "ԵԴ/503"
         }
        ],
        "news_issues": [
         {
          "url": "https://news.am/a",
          "title": "Acme delays handover"
         }
        ],
        "positives": [
         {
          "url": "https://google.com/search?q=x",
          "title": "skip"
         }
        ],
        "verify_links": [
         {
          "url": "https://verify.am/1"
         }
        ]
       }
      }
     }
    },
    "expect": [],
    "who": [],
    "soft": false
   },
   {
    "content": "match",
    "matched": "p1",
    "matched_on": "title",
    "evidence": "2/2 words of title"
   }
  ],
  [
   "https://a.am/x",
   "https://a.am/",
   "<p>hello</p> lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet",
   {
    "kinds": [
     "source"
    ],
    "projects": {
     "p1": {
      "id": "p1",
      "title": "Nor Avan Complex",
      "address": "Komitas 12, Yerevan",
      "developer": "Acme Group",
      "developer_group": "Acme Group",
      "source_url": "https://src.am/p/1",
      "sources": [
       {
        "url": "https://src.am/p/1"
       },
       {
        "url": "https://src2.am/x"
       },
       {
        "title": "no url"
       }
      ],
      "website": "https://acme.am/",
      "developer_website": "https://acme.am/",
      "social": {
       "facebook": "https://facebook.com/acme",
       "x": null
      },
      "videos": [
       "https://www.youtube.com/watch?v=abcdefghijk",
       "https://cdn.am/clip.mp4"
      ],
      "images": [
       "https://img.am/1.jpg"
      ],
      "price_verification": {
       "evidence_url": "https://ev.am/price"
      },
      "location_check": null,
      "developer_rep": {
       "research": {
        "legal_entities": [
         {
          "tax_id": "00144692",
          "name_hy": "«ԱԿՄԵ» ՍՊԸ",
          "name_en": "Acme LLC",
          "registry_url": "https://e-register.moj.am/hy/search/companies?query=00144692",
          "source_url": "https://reg.am/1"
         }
        ],
        "notable_cases": [
         {
          "url": "https://datalex.am/?app=AppCaseSearch&case_id=501",
          "case_number": "ԵԴ/501/2023"
         },
         {
          "url": "https://datalex.am/?app=AppCaseSearch&case_id=502",
          "case_number": "ԵԴ/502/2023"
         },
         {
          "url": "https://datalex.am/?app=AppCaseSearch&case_id=",
          "case_number": "ԵԴ/503"
         }
        ],
        "news_issues": [
         {
          "url": "https://news.am/a",
          "title": "Acme delays handover"
         }
        ],
        "positives": [
         {
          "url": "https://google.com/search?q=x",
          "title": "skip"
         }
        ],
        "verify_links": [
         {
          "url": "https://verify.am/1"
         }
        ]
       }
      }
     }
    },
    "expect": [],
    "who": [],
    "soft": false
   },
   {
    "page": "redirected_home",
    "content": "mismatch",
    "checked_projects": [
     "p1"
    ]
   }
  ],
  [
   "https://a.am/x",
   "https://a.am/x",
   "<title>404 Not Found</title> lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet",
   {
    "kinds": [
     "evidence"
    ],
    "projects": {},
    "expect": [
     "ԵԴ/501/2023"
    ],
    "who": [],
    "soft": false
   },
   {
    "page": "not_found_page",
    "content": "mismatch",
    "expected": [
     "ԵԴ/501/2023"
    ]
   }
  ],
  [
   "https://a.am/x",
   "https://a.am/x",
   "This domain is for sale. This domain is for sale. This domain is for sale. ",
   {
    "kinds": [
     "website"
    ],
    "projects": {
     "p1": {
      "id": "p1",
      "title": "Nor Avan Complex",
      "address": "Komitas 12, Yerevan",
      "developer": "Acme Group",
      "developer_group": "Acme Group",
      "source_url": "https://src.am/p/1",
      "sources": [
       {
        "url": "https://src.am/p/1"
       },
       {
        "url": "https://src2.am/x"
       },
       {
        "title": "no url"
       }
      ],
      "website": "https://acme.am/",
      "developer_website": "https://acme.am/",
      "social": {
       "facebook": "https://facebook.com/acme",
       "x": null
      },
      "videos": [
       "https://www.youtube.com/watch?v=abcdefghijk",
       "https://cdn.am/clip.mp4"
      ],
      "images": [
       "https://img.am/1.jpg"
      ],
      "price_verification": {
       "evidence_url": "https://ev.am/price"
      },
      "location_check": null,
      "developer_rep": {
       "research": {
        "legal_entities": [
         {
          "tax_id": "00144692",
          "name_hy": "«ԱԿՄԵ» ՍՊԸ",
          "name_en": "Acme LLC",
          "registry_url": "https://e-register.moj.am/hy/search/companies?query=00144692",
          "source_url": "https://reg.am/1"
         }
        ],
        "notable_cases": [
         {
          "url": "https://datalex.am/?app=AppCaseSearch&case_id=501",
          "case_number": "ԵԴ/501/2023"
         },
         {
          "url": "https://datalex.am/?app=AppCaseSearch&case_id=502",
          "case_number": "ԵԴ/502/2023"
         },
         {
          "url": "https://datalex.am/?app=AppCaseSearch&case_id=",
          "case_number": "ԵԴ/503"
         }
        ],
        "news_issues": [
         {
          "url": "https://news.am/a",
          "title": "Acme delays handover"
         }
        ],
        "positives": [
         {
          "url": "https://google.com/search?q=x",
          "title": "skip"
         }
        ],
        "verify_links": [
         {
          "url": "https://verify.am/1"
         }
        ]
       }
      }
     }
    },
    "expect": [],
    "who": [],
    "soft": false
   },
   {
    "page": "parked_or_placeholder",
    "content": "js_rendered"
   }
  ],
  [
   "https://a.am/x",
   "https://a.am/x",
   "This domain is for sale.  lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet",
   {
    "kinds": [
     "website"
    ],
    "projects": {
     "p1": {
      "id": "p1",
      "title": "Nor Avan Complex",
      "address": "Komitas 12, Yerevan",
      "developer": "Acme Group",
      "developer_group": "Acme Group",
      "source_url": "https://src.am/p/1",
      "sources": [
       {
        "url": "https://src.am/p/1"
       },
       {
        "url": "https://src2.am/x"
       },
       {
        "title": "no url"
       }
      ],
      "website": "https://acme.am/",
      "developer_website": "https://acme.am/",
      "social": {
       "facebook": "https://facebook.com/acme",
       "x": null
      },
      "videos": [
       "https://www.youtube.com/watch?v=abcdefghijk",
       "https://cdn.am/clip.mp4"
      ],
      "images": [
       "https://img.am/1.jpg"
      ],
      "price_verification": {
       "evidence_url": "https://ev.am/price"
      },
      "location_check": null,
      "developer_rep": {
       "research": {
        "legal_entities": [
         {
          "tax_id": "00144692",
          "name_hy": "«ԱԿՄԵ» ՍՊԸ",
          "name_en": "Acme LLC",
          "registry_url": "https://e-register.moj.am/hy/search/companies?query=00144692",
          "source_url": "https://reg.am/1"
         }
        ],
        "notable_cases": [
         {
          "url": "https://datalex.am/?app=AppCaseSearch&case_id=501",
          "case_number": "ԵԴ/501/2023"
         },
         {
          "url": "https://datalex.am/?app=AppCaseSearch&case_id=502",
          "case_number": "ԵԴ/502/2023"
         },
         {
          "url": "https://datalex.am/?app=AppCaseSearch&case_id=",
          "case_number": "ԵԴ/503"
         }
        ],
        "news_issues": [
         {
          "url": "https://news.am/a",
          "title": "Acme delays handover"
         }
        ],
        "positives": [
         {
          "url": "https://google.com/search?q=x",
          "title": "skip"
         }
        ],
        "verify_links": [
         {
          "url": "https://verify.am/1"
         }
        ]
       }
      }
     }
    },
    "expect": [],
    "who": [],
    "soft": false
   },
   {
    "content": "mismatch",
    "checked_projects": [
     "p1"
    ]
   }
  ],
  [
   "https://a.am/x",
   "https://a.am/x",
   "<p>case ԵԴ/501/2023 here</p> lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet",
   {
    "kinds": [
     "evidence"
    ],
    "projects": {},
    "expect": [
     "ԵԴ/501/2023"
    ],
    "who": [],
    "soft": false
   },
   {
    "content": "match",
    "matched_on": "ԵԴ/501/2023"
   }
  ],
  [
   "https://a.am/x",
   "https://a.am/x",
   "<p>nothing</p> lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet",
   {
    "kinds": [
     "evidence"
    ],
    "projects": {},
    "expect": [
     "ԵԴ/501/2023"
    ],
    "who": [],
    "soft": false
   },
   {
    "content": "mismatch",
    "expected": [
     "ԵԴ/501/2023"
    ]
   }
  ],
  [
   "https://a.am/x",
   "https://a.am/x",
   "<p>nothing</p> lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet",
   {
    "kinds": [
     "evidence"
    ],
    "projects": {},
    "expect": [
     "Delays in handover of Acme"
    ],
    "who": [],
    "soft": true
   },
   {
    "content": "weak",
    "expected": [
     "Delays in handover of Acme"
    ]
   }
  ],
  [
   "https://a.am/x",
   "https://a.am/x",
   "<p>nothing</p> lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet",
   {
    "kinds": [
     "evidence"
    ],
    "projects": {
     "p1": {
      "id": "p1",
      "title": "Nor Avan Complex",
      "address": "Komitas 12, Yerevan",
      "developer": "Acme Group",
      "developer_group": "Acme Group",
      "source_url": "https://src.am/p/1",
      "sources": [
       {
        "url": "https://src.am/p/1"
       },
       {
        "url": "https://src2.am/x"
       },
       {
        "title": "no url"
       }
      ],
      "website": "https://acme.am/",
      "developer_website": "https://acme.am/",
      "social": {
       "facebook": "https://facebook.com/acme",
       "x": null
      },
      "videos": [
       "https://www.youtube.com/watch?v=abcdefghijk",
       "https://cdn.am/clip.mp4"
      ],
      "images": [
       "https://img.am/1.jpg"
      ],
      "price_verification": {
       "evidence_url": "https://ev.am/price"
      },
      "location_check": null,
      "developer_rep": {
       "research": {
        "legal_entities": [
         {
          "tax_id": "00144692",
          "name_hy": "«ԱԿՄԵ» ՍՊԸ",
          "name_en": "Acme LLC",
          "registry_url": "https://e-register.moj.am/hy/search/companies?query=00144692",
          "source_url": "https://reg.am/1"
         }
        ],
        "notable_cases": [
         {
          "url": "https://datalex.am/?app=AppCaseSearch&case_id=501",
          "case_number": "ԵԴ/501/2023"
         },
         {
          "url": "https://datalex.am/?app=AppCaseSearch&case_id=502",
          "case_number": "ԵԴ/502/2023"
         },
         {
          "url": "https://datalex.am/?app=AppCaseSearch&case_id=",
          "case_number": "ԵԴ/503"
         }
        ],
        "news_issues": [
         {
          "url": "https://news.am/a",
          "title": "Acme delays handover"
         }
        ],
        "positives": [
         {
          "url": "https://google.com/search?q=x",
          "title": "skip"
         }
        ],
        "verify_links": [
         {
          "url": "https://verify.am/1"
         }
        ]
       }
      }
     }
    },
    "expect": [
     "q"
    ],
    "who": [],
    "soft": false
   },
   {
    "content": "mismatch",
    "expected": [
     "q"
    ]
   }
  ],
  [
   "https://a.am/x",
   "https://a.am/x",
   "<p>nothing</p> lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet",
   {
    "kinds": [
     "evidence"
    ],
    "projects": {},
    "expect": [],
    "who": [],
    "soft": false
   },
   {}
  ],
  [
   "https://a.am/x",
   "https://a.am/x",
   "<p>x</p>",
   {
    "kinds": [
     "evidence"
    ],
    "projects": {},
    "expect": [
     "ԵԴ/501/2023"
    ],
    "who": [],
    "soft": false
   },
   {
    "content": "js_rendered"
   }
  ],
  [
   "https://a.am/deep?id=3",
   "https://a.am/hy/",
   "<p>nothing</p> lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet lorem ipsum dolor sit amet",
   {
    "kinds": [
     "evidence"
    ],
    "projects": {},
    "expect": [
     "ԵԴ/501/2023"
    ],
    "who": [],
    "soft": false
   },
   {
    "page": "redirected_home",
    "content": "mismatch",
    "expected": [
     "ԵԴ/501/2023"
    ]
   }
  ]
 ]
};
/** [verdict, page, content, http status, url, expected status, expected reason] */
const STATUS_ROWS: [string, string | null, string | null, number, string, string, string][] = [
  ["ok", null, null, 200, "https://a.am/x", "ok", ""],
  ["ok", null, null, 200, "https://a.am/?q=1", "ok", ""],
  ["ok", null, "match", 200, "https://a.am/x", "ok", ""],
  ["ok", null, "match", 200, "https://a.am/?q=1", "ok", ""],
  ["ok", null, "mismatch", 200, "https://a.am/x", "changed", "mismatch"],
  ["ok", null, "mismatch", 200, "https://a.am/?q=1", "unverified", "weak"],
  ["ok", null, "weak", 200, "https://a.am/x", "unverified", "weak"],
  ["ok", null, "weak", 200, "https://a.am/?q=1", "unverified", "weak"],
  ["ok", null, "js_rendered", 200, "https://a.am/x", "unverified", "js"],
  ["ok", null, "js_rendered", 200, "https://a.am/?q=1", "unverified", "js"],
  ["ok", null, "empty", 200, "https://a.am/x", "unverified", "js"],
  ["ok", null, "empty", 200, "https://a.am/?q=1", "unverified", "js"],
  ["ok", null, "noresults", 200, "https://a.am/x", "changed", "noresults"],
  ["ok", null, "noresults", 200, "https://a.am/?q=1", "changed", "noresults"],
  ["ok", "redirected_home", null, 200, "https://a.am/x", "changed", "home"],
  ["ok", "redirected_home", null, 200, "https://a.am/?q=1", "changed", "home"],
  ["ok", "redirected_home", "match", 200, "https://a.am/x", "changed", "home"],
  ["ok", "redirected_home", "match", 200, "https://a.am/?q=1", "changed", "home"],
  ["ok", "redirected_home", "mismatch", 200, "https://a.am/x", "changed", "home"],
  ["ok", "redirected_home", "mismatch", 200, "https://a.am/?q=1", "changed", "home"],
  ["ok", "redirected_home", "weak", 200, "https://a.am/x", "changed", "home"],
  ["ok", "redirected_home", "weak", 200, "https://a.am/?q=1", "changed", "home"],
  ["ok", "redirected_home", "js_rendered", 200, "https://a.am/x", "changed", "home"],
  ["ok", "redirected_home", "js_rendered", 200, "https://a.am/?q=1", "changed", "home"],
  ["ok", "redirected_home", "empty", 200, "https://a.am/x", "changed", "home"],
  ["ok", "redirected_home", "empty", 200, "https://a.am/?q=1", "changed", "home"],
  ["ok", "redirected_home", "noresults", 200, "https://a.am/x", "changed", "noresults"],
  ["ok", "redirected_home", "noresults", 200, "https://a.am/?q=1", "changed", "noresults"],
  ["ok", "not_found_page", null, 200, "https://a.am/x", "changed", "404"],
  ["ok", "not_found_page", null, 200, "https://a.am/?q=1", "changed", "404"],
  ["ok", "not_found_page", "match", 200, "https://a.am/x", "changed", "404"],
  ["ok", "not_found_page", "match", 200, "https://a.am/?q=1", "changed", "404"],
  ["ok", "not_found_page", "mismatch", 200, "https://a.am/x", "changed", "404"],
  ["ok", "not_found_page", "mismatch", 200, "https://a.am/?q=1", "changed", "404"],
  ["ok", "not_found_page", "weak", 200, "https://a.am/x", "changed", "404"],
  ["ok", "not_found_page", "weak", 200, "https://a.am/?q=1", "changed", "404"],
  ["ok", "not_found_page", "js_rendered", 200, "https://a.am/x", "changed", "404"],
  ["ok", "not_found_page", "js_rendered", 200, "https://a.am/?q=1", "changed", "404"],
  ["ok", "not_found_page", "empty", 200, "https://a.am/x", "changed", "404"],
  ["ok", "not_found_page", "empty", 200, "https://a.am/?q=1", "changed", "404"],
  ["ok", "not_found_page", "noresults", 200, "https://a.am/x", "changed", "noresults"],
  ["ok", "not_found_page", "noresults", 200, "https://a.am/?q=1", "changed", "noresults"],
  ["ok", "parked_or_placeholder", null, 200, "https://a.am/x", "gone", "parked"],
  ["ok", "parked_or_placeholder", null, 200, "https://a.am/?q=1", "gone", "parked"],
  ["ok", "parked_or_placeholder", "match", 200, "https://a.am/x", "gone", "parked"],
  ["ok", "parked_or_placeholder", "match", 200, "https://a.am/?q=1", "gone", "parked"],
  ["ok", "parked_or_placeholder", "mismatch", 200, "https://a.am/x", "gone", "parked"],
  ["ok", "parked_or_placeholder", "mismatch", 200, "https://a.am/?q=1", "gone", "parked"],
  ["ok", "parked_or_placeholder", "weak", 200, "https://a.am/x", "gone", "parked"],
  ["ok", "parked_or_placeholder", "weak", 200, "https://a.am/?q=1", "gone", "parked"],
  ["ok", "parked_or_placeholder", "js_rendered", 200, "https://a.am/x", "gone", "parked"],
  ["ok", "parked_or_placeholder", "js_rendered", 200, "https://a.am/?q=1", "gone", "parked"],
  ["ok", "parked_or_placeholder", "empty", 200, "https://a.am/x", "gone", "parked"],
  ["ok", "parked_or_placeholder", "empty", 200, "https://a.am/?q=1", "gone", "parked"],
  ["ok", "parked_or_placeholder", "noresults", 200, "https://a.am/x", "changed", "noresults"],
  ["ok", "parked_or_placeholder", "noresults", 200, "https://a.am/?q=1", "changed", "noresults"],
  ["missing", null, null, 200, "https://a.am/x", "gone", "404"],
  ["missing", null, null, 200, "https://a.am/?q=1", "gone", "404"],
  ["missing", null, "match", 200, "https://a.am/x", "gone", "404"],
  ["missing", null, "match", 200, "https://a.am/?q=1", "gone", "404"],
  ["missing", null, "mismatch", 200, "https://a.am/x", "gone", "404"],
  ["missing", null, "mismatch", 200, "https://a.am/?q=1", "gone", "404"],
  ["missing", null, "weak", 200, "https://a.am/x", "gone", "404"],
  ["missing", null, "weak", 200, "https://a.am/?q=1", "gone", "404"],
  ["missing", null, "js_rendered", 200, "https://a.am/x", "gone", "404"],
  ["missing", null, "js_rendered", 200, "https://a.am/?q=1", "gone", "404"],
  ["missing", null, "empty", 200, "https://a.am/x", "gone", "404"],
  ["missing", null, "empty", 200, "https://a.am/?q=1", "gone", "404"],
  ["missing", null, "noresults", 200, "https://a.am/x", "gone", "404"],
  ["missing", null, "noresults", 200, "https://a.am/?q=1", "gone", "404"],
  ["missing", "redirected_home", null, 200, "https://a.am/x", "gone", "404"],
  ["missing", "redirected_home", null, 200, "https://a.am/?q=1", "gone", "404"],
  ["missing", "redirected_home", "match", 200, "https://a.am/x", "gone", "404"],
  ["missing", "redirected_home", "match", 200, "https://a.am/?q=1", "gone", "404"],
  ["missing", "redirected_home", "mismatch", 200, "https://a.am/x", "gone", "404"],
  ["missing", "redirected_home", "mismatch", 200, "https://a.am/?q=1", "gone", "404"],
  ["missing", "redirected_home", "weak", 200, "https://a.am/x", "gone", "404"],
  ["missing", "redirected_home", "weak", 200, "https://a.am/?q=1", "gone", "404"],
  ["missing", "redirected_home", "js_rendered", 200, "https://a.am/x", "gone", "404"],
  ["missing", "redirected_home", "js_rendered", 200, "https://a.am/?q=1", "gone", "404"],
  ["missing", "redirected_home", "empty", 200, "https://a.am/x", "gone", "404"],
  ["missing", "redirected_home", "empty", 200, "https://a.am/?q=1", "gone", "404"],
  ["missing", "redirected_home", "noresults", 200, "https://a.am/x", "gone", "404"],
  ["missing", "redirected_home", "noresults", 200, "https://a.am/?q=1", "gone", "404"],
  ["missing", "not_found_page", null, 200, "https://a.am/x", "gone", "404"],
  ["missing", "not_found_page", null, 200, "https://a.am/?q=1", "gone", "404"],
  ["missing", "not_found_page", "match", 200, "https://a.am/x", "gone", "404"],
  ["missing", "not_found_page", "match", 200, "https://a.am/?q=1", "gone", "404"],
  ["missing", "not_found_page", "mismatch", 200, "https://a.am/x", "gone", "404"],
  ["missing", "not_found_page", "mismatch", 200, "https://a.am/?q=1", "gone", "404"],
  ["missing", "not_found_page", "weak", 200, "https://a.am/x", "gone", "404"],
  ["missing", "not_found_page", "weak", 200, "https://a.am/?q=1", "gone", "404"],
  ["missing", "not_found_page", "js_rendered", 200, "https://a.am/x", "gone", "404"],
  ["missing", "not_found_page", "js_rendered", 200, "https://a.am/?q=1", "gone", "404"],
  ["missing", "not_found_page", "empty", 200, "https://a.am/x", "gone", "404"],
  ["missing", "not_found_page", "empty", 200, "https://a.am/?q=1", "gone", "404"],
  ["missing", "not_found_page", "noresults", 200, "https://a.am/x", "gone", "404"],
  ["missing", "not_found_page", "noresults", 200, "https://a.am/?q=1", "gone", "404"],
  ["missing", "parked_or_placeholder", null, 200, "https://a.am/x", "gone", "404"],
  ["missing", "parked_or_placeholder", null, 200, "https://a.am/?q=1", "gone", "404"],
  ["missing", "parked_or_placeholder", "match", 200, "https://a.am/x", "gone", "404"],
  ["missing", "parked_or_placeholder", "match", 200, "https://a.am/?q=1", "gone", "404"],
  ["missing", "parked_or_placeholder", "mismatch", 200, "https://a.am/x", "gone", "404"],
  ["missing", "parked_or_placeholder", "mismatch", 200, "https://a.am/?q=1", "gone", "404"],
  ["missing", "parked_or_placeholder", "weak", 200, "https://a.am/x", "gone", "404"],
  ["missing", "parked_or_placeholder", "weak", 200, "https://a.am/?q=1", "gone", "404"],
  ["missing", "parked_or_placeholder", "js_rendered", 200, "https://a.am/x", "gone", "404"],
  ["missing", "parked_or_placeholder", "js_rendered", 200, "https://a.am/?q=1", "gone", "404"],
  ["missing", "parked_or_placeholder", "empty", 200, "https://a.am/x", "gone", "404"],
  ["missing", "parked_or_placeholder", "empty", 200, "https://a.am/?q=1", "gone", "404"],
  ["missing", "parked_or_placeholder", "noresults", 200, "https://a.am/x", "gone", "404"],
  ["missing", "parked_or_placeholder", "noresults", 200, "https://a.am/?q=1", "gone", "404"],
  ["dns", null, null, 200, "https://a.am/x", "gone", "dns"],
  ["dns", null, null, 200, "https://a.am/?q=1", "gone", "dns"],
  ["dns", null, "match", 200, "https://a.am/x", "gone", "dns"],
  ["dns", null, "match", 200, "https://a.am/?q=1", "gone", "dns"],
  ["dns", null, "mismatch", 200, "https://a.am/x", "gone", "dns"],
  ["dns", null, "mismatch", 200, "https://a.am/?q=1", "gone", "dns"],
  ["dns", null, "weak", 200, "https://a.am/x", "gone", "dns"],
  ["dns", null, "weak", 200, "https://a.am/?q=1", "gone", "dns"],
  ["dns", null, "js_rendered", 200, "https://a.am/x", "gone", "dns"],
  ["dns", null, "js_rendered", 200, "https://a.am/?q=1", "gone", "dns"],
  ["dns", null, "empty", 200, "https://a.am/x", "gone", "dns"],
  ["dns", null, "empty", 200, "https://a.am/?q=1", "gone", "dns"],
  ["dns", null, "noresults", 200, "https://a.am/x", "gone", "dns"],
  ["dns", null, "noresults", 200, "https://a.am/?q=1", "gone", "dns"],
  ["dns", "redirected_home", null, 200, "https://a.am/x", "gone", "dns"],
  ["dns", "redirected_home", null, 200, "https://a.am/?q=1", "gone", "dns"],
  ["dns", "redirected_home", "match", 200, "https://a.am/x", "gone", "dns"],
  ["dns", "redirected_home", "match", 200, "https://a.am/?q=1", "gone", "dns"],
  ["dns", "redirected_home", "mismatch", 200, "https://a.am/x", "gone", "dns"],
  ["dns", "redirected_home", "mismatch", 200, "https://a.am/?q=1", "gone", "dns"],
  ["dns", "redirected_home", "weak", 200, "https://a.am/x", "gone", "dns"],
  ["dns", "redirected_home", "weak", 200, "https://a.am/?q=1", "gone", "dns"],
  ["dns", "redirected_home", "js_rendered", 200, "https://a.am/x", "gone", "dns"],
  ["dns", "redirected_home", "js_rendered", 200, "https://a.am/?q=1", "gone", "dns"],
  ["dns", "redirected_home", "empty", 200, "https://a.am/x", "gone", "dns"],
  ["dns", "redirected_home", "empty", 200, "https://a.am/?q=1", "gone", "dns"],
  ["dns", "redirected_home", "noresults", 200, "https://a.am/x", "gone", "dns"],
  ["dns", "redirected_home", "noresults", 200, "https://a.am/?q=1", "gone", "dns"],
  ["dns", "not_found_page", null, 200, "https://a.am/x", "gone", "dns"],
  ["dns", "not_found_page", null, 200, "https://a.am/?q=1", "gone", "dns"],
  ["dns", "not_found_page", "match", 200, "https://a.am/x", "gone", "dns"],
  ["dns", "not_found_page", "match", 200, "https://a.am/?q=1", "gone", "dns"],
  ["dns", "not_found_page", "mismatch", 200, "https://a.am/x", "gone", "dns"],
  ["dns", "not_found_page", "mismatch", 200, "https://a.am/?q=1", "gone", "dns"],
  ["dns", "not_found_page", "weak", 200, "https://a.am/x", "gone", "dns"],
  ["dns", "not_found_page", "weak", 200, "https://a.am/?q=1", "gone", "dns"],
  ["dns", "not_found_page", "js_rendered", 200, "https://a.am/x", "gone", "dns"],
  ["dns", "not_found_page", "js_rendered", 200, "https://a.am/?q=1", "gone", "dns"],
  ["dns", "not_found_page", "empty", 200, "https://a.am/x", "gone", "dns"],
  ["dns", "not_found_page", "empty", 200, "https://a.am/?q=1", "gone", "dns"],
  ["dns", "not_found_page", "noresults", 200, "https://a.am/x", "gone", "dns"],
  ["dns", "not_found_page", "noresults", 200, "https://a.am/?q=1", "gone", "dns"],
  ["dns", "parked_or_placeholder", null, 200, "https://a.am/x", "gone", "dns"],
  ["dns", "parked_or_placeholder", null, 200, "https://a.am/?q=1", "gone", "dns"],
  ["dns", "parked_or_placeholder", "match", 200, "https://a.am/x", "gone", "dns"],
  ["dns", "parked_or_placeholder", "match", 200, "https://a.am/?q=1", "gone", "dns"],
  ["dns", "parked_or_placeholder", "mismatch", 200, "https://a.am/x", "gone", "dns"],
  ["dns", "parked_or_placeholder", "mismatch", 200, "https://a.am/?q=1", "gone", "dns"],
  ["dns", "parked_or_placeholder", "weak", 200, "https://a.am/x", "gone", "dns"],
  ["dns", "parked_or_placeholder", "weak", 200, "https://a.am/?q=1", "gone", "dns"],
  ["dns", "parked_or_placeholder", "js_rendered", 200, "https://a.am/x", "gone", "dns"],
  ["dns", "parked_or_placeholder", "js_rendered", 200, "https://a.am/?q=1", "gone", "dns"],
  ["dns", "parked_or_placeholder", "empty", 200, "https://a.am/x", "gone", "dns"],
  ["dns", "parked_or_placeholder", "empty", 200, "https://a.am/?q=1", "gone", "dns"],
  ["dns", "parked_or_placeholder", "noresults", 200, "https://a.am/x", "gone", "dns"],
  ["dns", "parked_or_placeholder", "noresults", 200, "https://a.am/?q=1", "gone", "dns"],
  ["unreachable", null, null, 200, "https://a.am/x", "gone", "unreachable"],
  ["unreachable", null, null, 200, "https://a.am/?q=1", "gone", "unreachable"],
  ["unreachable", null, "match", 200, "https://a.am/x", "gone", "unreachable"],
  ["unreachable", null, "match", 200, "https://a.am/?q=1", "gone", "unreachable"],
  ["unreachable", null, "mismatch", 200, "https://a.am/x", "gone", "unreachable"],
  ["unreachable", null, "mismatch", 200, "https://a.am/?q=1", "gone", "unreachable"],
  ["unreachable", null, "weak", 200, "https://a.am/x", "gone", "unreachable"],
  ["unreachable", null, "weak", 200, "https://a.am/?q=1", "gone", "unreachable"],
  ["unreachable", null, "js_rendered", 200, "https://a.am/x", "gone", "unreachable"],
  ["unreachable", null, "js_rendered", 200, "https://a.am/?q=1", "gone", "unreachable"],
  ["unreachable", null, "empty", 200, "https://a.am/x", "gone", "unreachable"],
  ["unreachable", null, "empty", 200, "https://a.am/?q=1", "gone", "unreachable"],
  ["unreachable", null, "noresults", 200, "https://a.am/x", "gone", "unreachable"],
  ["unreachable", null, "noresults", 200, "https://a.am/?q=1", "gone", "unreachable"],
  ["unreachable", "redirected_home", null, 200, "https://a.am/x", "gone", "unreachable"],
  ["unreachable", "redirected_home", null, 200, "https://a.am/?q=1", "gone", "unreachable"],
  ["unreachable", "redirected_home", "match", 200, "https://a.am/x", "gone", "unreachable"],
  ["unreachable", "redirected_home", "match", 200, "https://a.am/?q=1", "gone", "unreachable"],
  ["unreachable", "redirected_home", "mismatch", 200, "https://a.am/x", "gone", "unreachable"],
  ["unreachable", "redirected_home", "mismatch", 200, "https://a.am/?q=1", "gone", "unreachable"],
  ["unreachable", "redirected_home", "weak", 200, "https://a.am/x", "gone", "unreachable"],
  ["unreachable", "redirected_home", "weak", 200, "https://a.am/?q=1", "gone", "unreachable"],
  ["unreachable", "redirected_home", "js_rendered", 200, "https://a.am/x", "gone", "unreachable"],
  ["unreachable", "redirected_home", "js_rendered", 200, "https://a.am/?q=1", "gone", "unreachable"],
  ["unreachable", "redirected_home", "empty", 200, "https://a.am/x", "gone", "unreachable"],
  ["unreachable", "redirected_home", "empty", 200, "https://a.am/?q=1", "gone", "unreachable"],
  ["unreachable", "redirected_home", "noresults", 200, "https://a.am/x", "gone", "unreachable"],
  ["unreachable", "redirected_home", "noresults", 200, "https://a.am/?q=1", "gone", "unreachable"],
  ["unreachable", "not_found_page", null, 200, "https://a.am/x", "gone", "unreachable"],
  ["unreachable", "not_found_page", null, 200, "https://a.am/?q=1", "gone", "unreachable"],
  ["unreachable", "not_found_page", "match", 200, "https://a.am/x", "gone", "unreachable"],
  ["unreachable", "not_found_page", "match", 200, "https://a.am/?q=1", "gone", "unreachable"],
  ["unreachable", "not_found_page", "mismatch", 200, "https://a.am/x", "gone", "unreachable"],
  ["unreachable", "not_found_page", "mismatch", 200, "https://a.am/?q=1", "gone", "unreachable"],
  ["unreachable", "not_found_page", "weak", 200, "https://a.am/x", "gone", "unreachable"],
  ["unreachable", "not_found_page", "weak", 200, "https://a.am/?q=1", "gone", "unreachable"],
  ["unreachable", "not_found_page", "js_rendered", 200, "https://a.am/x", "gone", "unreachable"],
  ["unreachable", "not_found_page", "js_rendered", 200, "https://a.am/?q=1", "gone", "unreachable"],
  ["unreachable", "not_found_page", "empty", 200, "https://a.am/x", "gone", "unreachable"],
  ["unreachable", "not_found_page", "empty", 200, "https://a.am/?q=1", "gone", "unreachable"],
  ["unreachable", "not_found_page", "noresults", 200, "https://a.am/x", "gone", "unreachable"],
  ["unreachable", "not_found_page", "noresults", 200, "https://a.am/?q=1", "gone", "unreachable"],
  ["unreachable", "parked_or_placeholder", null, 200, "https://a.am/x", "gone", "unreachable"],
  ["unreachable", "parked_or_placeholder", null, 200, "https://a.am/?q=1", "gone", "unreachable"],
  ["unreachable", "parked_or_placeholder", "match", 200, "https://a.am/x", "gone", "unreachable"],
  ["unreachable", "parked_or_placeholder", "match", 200, "https://a.am/?q=1", "gone", "unreachable"],
  ["unreachable", "parked_or_placeholder", "mismatch", 200, "https://a.am/x", "gone", "unreachable"],
  ["unreachable", "parked_or_placeholder", "mismatch", 200, "https://a.am/?q=1", "gone", "unreachable"],
  ["unreachable", "parked_or_placeholder", "weak", 200, "https://a.am/x", "gone", "unreachable"],
  ["unreachable", "parked_or_placeholder", "weak", 200, "https://a.am/?q=1", "gone", "unreachable"],
  ["unreachable", "parked_or_placeholder", "js_rendered", 200, "https://a.am/x", "gone", "unreachable"],
  ["unreachable", "parked_or_placeholder", "js_rendered", 200, "https://a.am/?q=1", "gone", "unreachable"],
  ["unreachable", "parked_or_placeholder", "empty", 200, "https://a.am/x", "gone", "unreachable"],
  ["unreachable", "parked_or_placeholder", "empty", 200, "https://a.am/?q=1", "gone", "unreachable"],
  ["unreachable", "parked_or_placeholder", "noresults", 200, "https://a.am/x", "gone", "unreachable"],
  ["unreachable", "parked_or_placeholder", "noresults", 200, "https://a.am/?q=1", "gone", "unreachable"],
  ["blocked", null, null, 200, "https://a.am/x", "unverified", "blocked"],
  ["blocked", null, null, 200, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", null, null, 403, "https://a.am/x", "unverified", "blocked"],
  ["blocked", null, null, 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", null, "match", 200, "https://a.am/x", "unverified", "blocked"],
  ["blocked", null, "match", 200, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", null, "match", 403, "https://a.am/x", "unverified", "blocked"],
  ["blocked", null, "match", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", null, "mismatch", 200, "https://a.am/x", "unverified", "blocked"],
  ["blocked", null, "mismatch", 200, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", null, "mismatch", 403, "https://a.am/x", "unverified", "blocked"],
  ["blocked", null, "mismatch", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", null, "weak", 200, "https://a.am/x", "unverified", "blocked"],
  ["blocked", null, "weak", 200, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", null, "weak", 403, "https://a.am/x", "unverified", "blocked"],
  ["blocked", null, "weak", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", null, "js_rendered", 200, "https://a.am/x", "unverified", "blocked"],
  ["blocked", null, "js_rendered", 200, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", null, "js_rendered", 403, "https://a.am/x", "unverified", "blocked"],
  ["blocked", null, "js_rendered", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", null, "empty", 200, "https://a.am/x", "unverified", "blocked"],
  ["blocked", null, "empty", 200, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", null, "empty", 403, "https://a.am/x", "unverified", "blocked"],
  ["blocked", null, "empty", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", null, "noresults", 200, "https://a.am/x", "unverified", "blocked"],
  ["blocked", null, "noresults", 200, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", null, "noresults", 403, "https://a.am/x", "unverified", "blocked"],
  ["blocked", null, "noresults", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "redirected_home", null, 200, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "redirected_home", null, 200, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "redirected_home", null, 403, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "redirected_home", null, 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "redirected_home", "match", 200, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "redirected_home", "match", 200, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "redirected_home", "match", 403, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "redirected_home", "match", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "redirected_home", "mismatch", 200, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "redirected_home", "mismatch", 200, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "redirected_home", "mismatch", 403, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "redirected_home", "mismatch", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "redirected_home", "weak", 200, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "redirected_home", "weak", 200, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "redirected_home", "weak", 403, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "redirected_home", "weak", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "redirected_home", "js_rendered", 200, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "redirected_home", "js_rendered", 200, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "redirected_home", "js_rendered", 403, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "redirected_home", "js_rendered", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "redirected_home", "empty", 200, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "redirected_home", "empty", 200, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "redirected_home", "empty", 403, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "redirected_home", "empty", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "redirected_home", "noresults", 200, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "redirected_home", "noresults", 200, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "redirected_home", "noresults", 403, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "redirected_home", "noresults", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "not_found_page", null, 200, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "not_found_page", null, 200, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "not_found_page", null, 403, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "not_found_page", null, 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "not_found_page", "match", 200, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "not_found_page", "match", 200, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "not_found_page", "match", 403, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "not_found_page", "match", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "not_found_page", "mismatch", 200, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "not_found_page", "mismatch", 200, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "not_found_page", "mismatch", 403, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "not_found_page", "mismatch", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "not_found_page", "weak", 200, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "not_found_page", "weak", 200, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "not_found_page", "weak", 403, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "not_found_page", "weak", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "not_found_page", "js_rendered", 200, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "not_found_page", "js_rendered", 200, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "not_found_page", "js_rendered", 403, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "not_found_page", "js_rendered", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "not_found_page", "empty", 200, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "not_found_page", "empty", 200, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "not_found_page", "empty", 403, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "not_found_page", "empty", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "not_found_page", "noresults", 200, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "not_found_page", "noresults", 200, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "not_found_page", "noresults", 403, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "not_found_page", "noresults", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "parked_or_placeholder", null, 200, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "parked_or_placeholder", null, 200, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "parked_or_placeholder", null, 403, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "parked_or_placeholder", null, 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "parked_or_placeholder", "match", 200, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "parked_or_placeholder", "match", 200, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "parked_or_placeholder", "match", 403, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "parked_or_placeholder", "match", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "parked_or_placeholder", "mismatch", 200, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "parked_or_placeholder", "mismatch", 200, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "parked_or_placeholder", "mismatch", 403, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "parked_or_placeholder", "mismatch", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "parked_or_placeholder", "weak", 200, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "parked_or_placeholder", "weak", 200, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "parked_or_placeholder", "weak", 403, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "parked_or_placeholder", "weak", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "parked_or_placeholder", "js_rendered", 200, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "parked_or_placeholder", "js_rendered", 200, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "parked_or_placeholder", "js_rendered", 403, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "parked_or_placeholder", "js_rendered", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "parked_or_placeholder", "empty", 200, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "parked_or_placeholder", "empty", 200, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "parked_or_placeholder", "empty", 403, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "parked_or_placeholder", "empty", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "parked_or_placeholder", "noresults", 200, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "parked_or_placeholder", "noresults", 200, "https://a.am/?q=1", "unverified", "blocked"],
  ["blocked", "parked_or_placeholder", "noresults", 403, "https://a.am/x", "unverified", "blocked"],
  ["blocked", "parked_or_placeholder", "noresults", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["error", null, null, 200, "https://a.am/x", "unverified", "error"],
  ["error", null, null, 200, "https://a.am/?q=1", "unverified", "error"],
  ["error", null, null, 403, "https://a.am/x", "unverified", "blocked"],
  ["error", null, null, 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["error", null, "match", 200, "https://a.am/x", "unverified", "error"],
  ["error", null, "match", 200, "https://a.am/?q=1", "unverified", "error"],
  ["error", null, "match", 403, "https://a.am/x", "unverified", "blocked"],
  ["error", null, "match", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["error", null, "mismatch", 200, "https://a.am/x", "unverified", "error"],
  ["error", null, "mismatch", 200, "https://a.am/?q=1", "unverified", "error"],
  ["error", null, "mismatch", 403, "https://a.am/x", "unverified", "blocked"],
  ["error", null, "mismatch", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["error", null, "weak", 200, "https://a.am/x", "unverified", "error"],
  ["error", null, "weak", 200, "https://a.am/?q=1", "unverified", "error"],
  ["error", null, "weak", 403, "https://a.am/x", "unverified", "blocked"],
  ["error", null, "weak", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["error", null, "js_rendered", 200, "https://a.am/x", "unverified", "error"],
  ["error", null, "js_rendered", 200, "https://a.am/?q=1", "unverified", "error"],
  ["error", null, "js_rendered", 403, "https://a.am/x", "unverified", "blocked"],
  ["error", null, "js_rendered", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["error", null, "empty", 200, "https://a.am/x", "unverified", "error"],
  ["error", null, "empty", 200, "https://a.am/?q=1", "unverified", "error"],
  ["error", null, "empty", 403, "https://a.am/x", "unverified", "blocked"],
  ["error", null, "empty", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["error", null, "noresults", 200, "https://a.am/x", "unverified", "error"],
  ["error", null, "noresults", 200, "https://a.am/?q=1", "unverified", "error"],
  ["error", null, "noresults", 403, "https://a.am/x", "unverified", "blocked"],
  ["error", null, "noresults", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["error", "redirected_home", null, 200, "https://a.am/x", "unverified", "error"],
  ["error", "redirected_home", null, 200, "https://a.am/?q=1", "unverified", "error"],
  ["error", "redirected_home", null, 403, "https://a.am/x", "unverified", "blocked"],
  ["error", "redirected_home", null, 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["error", "redirected_home", "match", 200, "https://a.am/x", "unverified", "error"],
  ["error", "redirected_home", "match", 200, "https://a.am/?q=1", "unverified", "error"],
  ["error", "redirected_home", "match", 403, "https://a.am/x", "unverified", "blocked"],
  ["error", "redirected_home", "match", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["error", "redirected_home", "mismatch", 200, "https://a.am/x", "unverified", "error"],
  ["error", "redirected_home", "mismatch", 200, "https://a.am/?q=1", "unverified", "error"],
  ["error", "redirected_home", "mismatch", 403, "https://a.am/x", "unverified", "blocked"],
  ["error", "redirected_home", "mismatch", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["error", "redirected_home", "weak", 200, "https://a.am/x", "unverified", "error"],
  ["error", "redirected_home", "weak", 200, "https://a.am/?q=1", "unverified", "error"],
  ["error", "redirected_home", "weak", 403, "https://a.am/x", "unverified", "blocked"],
  ["error", "redirected_home", "weak", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["error", "redirected_home", "js_rendered", 200, "https://a.am/x", "unverified", "error"],
  ["error", "redirected_home", "js_rendered", 200, "https://a.am/?q=1", "unverified", "error"],
  ["error", "redirected_home", "js_rendered", 403, "https://a.am/x", "unverified", "blocked"],
  ["error", "redirected_home", "js_rendered", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["error", "redirected_home", "empty", 200, "https://a.am/x", "unverified", "error"],
  ["error", "redirected_home", "empty", 200, "https://a.am/?q=1", "unverified", "error"],
  ["error", "redirected_home", "empty", 403, "https://a.am/x", "unverified", "blocked"],
  ["error", "redirected_home", "empty", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["error", "redirected_home", "noresults", 200, "https://a.am/x", "unverified", "error"],
  ["error", "redirected_home", "noresults", 200, "https://a.am/?q=1", "unverified", "error"],
  ["error", "redirected_home", "noresults", 403, "https://a.am/x", "unverified", "blocked"],
  ["error", "redirected_home", "noresults", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["error", "not_found_page", null, 200, "https://a.am/x", "unverified", "error"],
  ["error", "not_found_page", null, 200, "https://a.am/?q=1", "unverified", "error"],
  ["error", "not_found_page", null, 403, "https://a.am/x", "unverified", "blocked"],
  ["error", "not_found_page", null, 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["error", "not_found_page", "match", 200, "https://a.am/x", "unverified", "error"],
  ["error", "not_found_page", "match", 200, "https://a.am/?q=1", "unverified", "error"],
  ["error", "not_found_page", "match", 403, "https://a.am/x", "unverified", "blocked"],
  ["error", "not_found_page", "match", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["error", "not_found_page", "mismatch", 200, "https://a.am/x", "unverified", "error"],
  ["error", "not_found_page", "mismatch", 200, "https://a.am/?q=1", "unverified", "error"],
  ["error", "not_found_page", "mismatch", 403, "https://a.am/x", "unverified", "blocked"],
  ["error", "not_found_page", "mismatch", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["error", "not_found_page", "weak", 200, "https://a.am/x", "unverified", "error"],
  ["error", "not_found_page", "weak", 200, "https://a.am/?q=1", "unverified", "error"],
  ["error", "not_found_page", "weak", 403, "https://a.am/x", "unverified", "blocked"],
  ["error", "not_found_page", "weak", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["error", "not_found_page", "js_rendered", 200, "https://a.am/x", "unverified", "error"],
  ["error", "not_found_page", "js_rendered", 200, "https://a.am/?q=1", "unverified", "error"],
  ["error", "not_found_page", "js_rendered", 403, "https://a.am/x", "unverified", "blocked"],
  ["error", "not_found_page", "js_rendered", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["error", "not_found_page", "empty", 200, "https://a.am/x", "unverified", "error"],
  ["error", "not_found_page", "empty", 200, "https://a.am/?q=1", "unverified", "error"],
  ["error", "not_found_page", "empty", 403, "https://a.am/x", "unverified", "blocked"],
  ["error", "not_found_page", "empty", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["error", "not_found_page", "noresults", 200, "https://a.am/x", "unverified", "error"],
  ["error", "not_found_page", "noresults", 200, "https://a.am/?q=1", "unverified", "error"],
  ["error", "not_found_page", "noresults", 403, "https://a.am/x", "unverified", "blocked"],
  ["error", "not_found_page", "noresults", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["error", "parked_or_placeholder", null, 200, "https://a.am/x", "unverified", "error"],
  ["error", "parked_or_placeholder", null, 200, "https://a.am/?q=1", "unverified", "error"],
  ["error", "parked_or_placeholder", null, 403, "https://a.am/x", "unverified", "blocked"],
  ["error", "parked_or_placeholder", null, 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["error", "parked_or_placeholder", "match", 200, "https://a.am/x", "unverified", "error"],
  ["error", "parked_or_placeholder", "match", 200, "https://a.am/?q=1", "unverified", "error"],
  ["error", "parked_or_placeholder", "match", 403, "https://a.am/x", "unverified", "blocked"],
  ["error", "parked_or_placeholder", "match", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["error", "parked_or_placeholder", "mismatch", 200, "https://a.am/x", "unverified", "error"],
  ["error", "parked_or_placeholder", "mismatch", 200, "https://a.am/?q=1", "unverified", "error"],
  ["error", "parked_or_placeholder", "mismatch", 403, "https://a.am/x", "unverified", "blocked"],
  ["error", "parked_or_placeholder", "mismatch", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["error", "parked_or_placeholder", "weak", 200, "https://a.am/x", "unverified", "error"],
  ["error", "parked_or_placeholder", "weak", 200, "https://a.am/?q=1", "unverified", "error"],
  ["error", "parked_or_placeholder", "weak", 403, "https://a.am/x", "unverified", "blocked"],
  ["error", "parked_or_placeholder", "weak", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["error", "parked_or_placeholder", "js_rendered", 200, "https://a.am/x", "unverified", "error"],
  ["error", "parked_or_placeholder", "js_rendered", 200, "https://a.am/?q=1", "unverified", "error"],
  ["error", "parked_or_placeholder", "js_rendered", 403, "https://a.am/x", "unverified", "blocked"],
  ["error", "parked_or_placeholder", "js_rendered", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["error", "parked_or_placeholder", "empty", 200, "https://a.am/x", "unverified", "error"],
  ["error", "parked_or_placeholder", "empty", 200, "https://a.am/?q=1", "unverified", "error"],
  ["error", "parked_or_placeholder", "empty", 403, "https://a.am/x", "unverified", "blocked"],
  ["error", "parked_or_placeholder", "empty", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["error", "parked_or_placeholder", "noresults", 200, "https://a.am/x", "unverified", "error"],
  ["error", "parked_or_placeholder", "noresults", 200, "https://a.am/?q=1", "unverified", "error"],
  ["error", "parked_or_placeholder", "noresults", 403, "https://a.am/x", "unverified", "blocked"],
  ["error", "parked_or_placeholder", "noresults", 403, "https://a.am/?q=1", "unverified", "blocked"],
  ["captcha", null, null, 200, "https://a.am/x", "unverified", "captcha"],
  ["captcha", null, null, 200, "https://a.am/?q=1", "unverified", "captcha"],
  ["captcha", null, "match", 200, "https://a.am/x", "unverified", "captcha"],
  ["captcha", null, "match", 200, "https://a.am/?q=1", "unverified", "captcha"],
  ["captcha", null, "mismatch", 200, "https://a.am/x", "unverified", "captcha"],
  ["captcha", null, "mismatch", 200, "https://a.am/?q=1", "unverified", "captcha"],
  ["captcha", null, "weak", 200, "https://a.am/x", "unverified", "captcha"],
  ["captcha", null, "weak", 200, "https://a.am/?q=1", "unverified", "captcha"],
  ["captcha", null, "js_rendered", 200, "https://a.am/x", "unverified", "captcha"],
  ["captcha", null, "js_rendered", 200, "https://a.am/?q=1", "unverified", "captcha"],
  ["captcha", null, "empty", 200, "https://a.am/x", "unverified", "captcha"],
  ["captcha", null, "empty", 200, "https://a.am/?q=1", "unverified", "captcha"],
  ["captcha", null, "noresults", 200, "https://a.am/x", "unverified", "captcha"],
  ["captcha", null, "noresults", 200, "https://a.am/?q=1", "unverified", "captcha"],
  ["captcha", "redirected_home", null, 200, "https://a.am/x", "unverified", "captcha"],
  ["captcha", "redirected_home", null, 200, "https://a.am/?q=1", "unverified", "captcha"],
  ["captcha", "redirected_home", "match", 200, "https://a.am/x", "unverified", "captcha"],
  ["captcha", "redirected_home", "match", 200, "https://a.am/?q=1", "unverified", "captcha"],
  ["captcha", "redirected_home", "mismatch", 200, "https://a.am/x", "unverified", "captcha"],
  ["captcha", "redirected_home", "mismatch", 200, "https://a.am/?q=1", "unverified", "captcha"],
  ["captcha", "redirected_home", "weak", 200, "https://a.am/x", "unverified", "captcha"],
  ["captcha", "redirected_home", "weak", 200, "https://a.am/?q=1", "unverified", "captcha"],
  ["captcha", "redirected_home", "js_rendered", 200, "https://a.am/x", "unverified", "captcha"],
  ["captcha", "redirected_home", "js_rendered", 200, "https://a.am/?q=1", "unverified", "captcha"],
  ["captcha", "redirected_home", "empty", 200, "https://a.am/x", "unverified", "captcha"],
  ["captcha", "redirected_home", "empty", 200, "https://a.am/?q=1", "unverified", "captcha"],
  ["captcha", "redirected_home", "noresults", 200, "https://a.am/x", "unverified", "captcha"],
  ["captcha", "redirected_home", "noresults", 200, "https://a.am/?q=1", "unverified", "captcha"],
  ["captcha", "not_found_page", null, 200, "https://a.am/x", "unverified", "captcha"],
  ["captcha", "not_found_page", null, 200, "https://a.am/?q=1", "unverified", "captcha"],
  ["captcha", "not_found_page", "match", 200, "https://a.am/x", "unverified", "captcha"],
  ["captcha", "not_found_page", "match", 200, "https://a.am/?q=1", "unverified", "captcha"],
  ["captcha", "not_found_page", "mismatch", 200, "https://a.am/x", "unverified", "captcha"],
  ["captcha", "not_found_page", "mismatch", 200, "https://a.am/?q=1", "unverified", "captcha"],
  ["captcha", "not_found_page", "weak", 200, "https://a.am/x", "unverified", "captcha"],
  ["captcha", "not_found_page", "weak", 200, "https://a.am/?q=1", "unverified", "captcha"],
  ["captcha", "not_found_page", "js_rendered", 200, "https://a.am/x", "unverified", "captcha"],
  ["captcha", "not_found_page", "js_rendered", 200, "https://a.am/?q=1", "unverified", "captcha"],
  ["captcha", "not_found_page", "empty", 200, "https://a.am/x", "unverified", "captcha"],
  ["captcha", "not_found_page", "empty", 200, "https://a.am/?q=1", "unverified", "captcha"],
  ["captcha", "not_found_page", "noresults", 200, "https://a.am/x", "unverified", "captcha"],
  ["captcha", "not_found_page", "noresults", 200, "https://a.am/?q=1", "unverified", "captcha"],
  ["captcha", "parked_or_placeholder", null, 200, "https://a.am/x", "unverified", "captcha"],
  ["captcha", "parked_or_placeholder", null, 200, "https://a.am/?q=1", "unverified", "captcha"],
  ["captcha", "parked_or_placeholder", "match", 200, "https://a.am/x", "unverified", "captcha"],
  ["captcha", "parked_or_placeholder", "match", 200, "https://a.am/?q=1", "unverified", "captcha"],
  ["captcha", "parked_or_placeholder", "mismatch", 200, "https://a.am/x", "unverified", "captcha"],
  ["captcha", "parked_or_placeholder", "mismatch", 200, "https://a.am/?q=1", "unverified", "captcha"],
  ["captcha", "parked_or_placeholder", "weak", 200, "https://a.am/x", "unverified", "captcha"],
  ["captcha", "parked_or_placeholder", "weak", 200, "https://a.am/?q=1", "unverified", "captcha"],
  ["captcha", "parked_or_placeholder", "js_rendered", 200, "https://a.am/x", "unverified", "captcha"],
  ["captcha", "parked_or_placeholder", "js_rendered", 200, "https://a.am/?q=1", "unverified", "captcha"],
  ["captcha", "parked_or_placeholder", "empty", 200, "https://a.am/x", "unverified", "captcha"],
  ["captcha", "parked_or_placeholder", "empty", 200, "https://a.am/?q=1", "unverified", "captcha"],
  ["captcha", "parked_or_placeholder", "noresults", 200, "https://a.am/x", "unverified", "captcha"],
  ["captcha", "parked_or_placeholder", "noresults", 200, "https://a.am/?q=1", "unverified", "captcha"],
  ["login", null, null, 200, "https://a.am/x", "unverified", "login"],
  ["login", null, null, 200, "https://a.am/?q=1", "unverified", "login"],
  ["login", null, "match", 200, "https://a.am/x", "unverified", "login"],
  ["login", null, "match", 200, "https://a.am/?q=1", "unverified", "login"],
  ["login", null, "mismatch", 200, "https://a.am/x", "unverified", "login"],
  ["login", null, "mismatch", 200, "https://a.am/?q=1", "unverified", "login"],
  ["login", null, "weak", 200, "https://a.am/x", "unverified", "login"],
  ["login", null, "weak", 200, "https://a.am/?q=1", "unverified", "login"],
  ["login", null, "js_rendered", 200, "https://a.am/x", "unverified", "login"],
  ["login", null, "js_rendered", 200, "https://a.am/?q=1", "unverified", "login"],
  ["login", null, "empty", 200, "https://a.am/x", "unverified", "login"],
  ["login", null, "empty", 200, "https://a.am/?q=1", "unverified", "login"],
  ["login", null, "noresults", 200, "https://a.am/x", "unverified", "login"],
  ["login", null, "noresults", 200, "https://a.am/?q=1", "unverified", "login"],
  ["login", "redirected_home", null, 200, "https://a.am/x", "unverified", "login"],
  ["login", "redirected_home", null, 200, "https://a.am/?q=1", "unverified", "login"],
  ["login", "redirected_home", "match", 200, "https://a.am/x", "unverified", "login"],
  ["login", "redirected_home", "match", 200, "https://a.am/?q=1", "unverified", "login"],
  ["login", "redirected_home", "mismatch", 200, "https://a.am/x", "unverified", "login"],
  ["login", "redirected_home", "mismatch", 200, "https://a.am/?q=1", "unverified", "login"],
  ["login", "redirected_home", "weak", 200, "https://a.am/x", "unverified", "login"],
  ["login", "redirected_home", "weak", 200, "https://a.am/?q=1", "unverified", "login"],
  ["login", "redirected_home", "js_rendered", 200, "https://a.am/x", "unverified", "login"],
  ["login", "redirected_home", "js_rendered", 200, "https://a.am/?q=1", "unverified", "login"],
  ["login", "redirected_home", "empty", 200, "https://a.am/x", "unverified", "login"],
  ["login", "redirected_home", "empty", 200, "https://a.am/?q=1", "unverified", "login"],
  ["login", "redirected_home", "noresults", 200, "https://a.am/x", "unverified", "login"],
  ["login", "redirected_home", "noresults", 200, "https://a.am/?q=1", "unverified", "login"],
  ["login", "not_found_page", null, 200, "https://a.am/x", "unverified", "login"],
  ["login", "not_found_page", null, 200, "https://a.am/?q=1", "unverified", "login"],
  ["login", "not_found_page", "match", 200, "https://a.am/x", "unverified", "login"],
  ["login", "not_found_page", "match", 200, "https://a.am/?q=1", "unverified", "login"],
  ["login", "not_found_page", "mismatch", 200, "https://a.am/x", "unverified", "login"],
  ["login", "not_found_page", "mismatch", 200, "https://a.am/?q=1", "unverified", "login"],
  ["login", "not_found_page", "weak", 200, "https://a.am/x", "unverified", "login"],
  ["login", "not_found_page", "weak", 200, "https://a.am/?q=1", "unverified", "login"],
  ["login", "not_found_page", "js_rendered", 200, "https://a.am/x", "unverified", "login"],
  ["login", "not_found_page", "js_rendered", 200, "https://a.am/?q=1", "unverified", "login"],
  ["login", "not_found_page", "empty", 200, "https://a.am/x", "unverified", "login"],
  ["login", "not_found_page", "empty", 200, "https://a.am/?q=1", "unverified", "login"],
  ["login", "not_found_page", "noresults", 200, "https://a.am/x", "unverified", "login"],
  ["login", "not_found_page", "noresults", 200, "https://a.am/?q=1", "unverified", "login"],
  ["login", "parked_or_placeholder", null, 200, "https://a.am/x", "unverified", "login"],
  ["login", "parked_or_placeholder", null, 200, "https://a.am/?q=1", "unverified", "login"],
  ["login", "parked_or_placeholder", "match", 200, "https://a.am/x", "unverified", "login"],
  ["login", "parked_or_placeholder", "match", 200, "https://a.am/?q=1", "unverified", "login"],
  ["login", "parked_or_placeholder", "mismatch", 200, "https://a.am/x", "unverified", "login"],
  ["login", "parked_or_placeholder", "mismatch", 200, "https://a.am/?q=1", "unverified", "login"],
  ["login", "parked_or_placeholder", "weak", 200, "https://a.am/x", "unverified", "login"],
  ["login", "parked_or_placeholder", "weak", 200, "https://a.am/?q=1", "unverified", "login"],
  ["login", "parked_or_placeholder", "js_rendered", 200, "https://a.am/x", "unverified", "login"],
  ["login", "parked_or_placeholder", "js_rendered", 200, "https://a.am/?q=1", "unverified", "login"],
  ["login", "parked_or_placeholder", "empty", 200, "https://a.am/x", "unverified", "login"],
  ["login", "parked_or_placeholder", "empty", 200, "https://a.am/?q=1", "unverified", "login"],
  ["login", "parked_or_placeholder", "noresults", 200, "https://a.am/x", "unverified", "login"],
  ["login", "parked_or_placeholder", "noresults", 200, "https://a.am/?q=1", "unverified", "login"],
  ["not_embeddable", null, null, 200, "https://a.am/x", "changed", "noembed"],
  ["not_embeddable", null, null, 200, "https://a.am/?q=1", "changed", "noembed"],
  ["not_embeddable", null, "match", 200, "https://a.am/x", "changed", "noembed"],
  ["not_embeddable", null, "match", 200, "https://a.am/?q=1", "changed", "noembed"],
  ["not_embeddable", null, "mismatch", 200, "https://a.am/x", "changed", "noembed"],
  ["not_embeddable", null, "mismatch", 200, "https://a.am/?q=1", "changed", "noembed"],
  ["not_embeddable", null, "weak", 200, "https://a.am/x", "changed", "noembed"],
  ["not_embeddable", null, "weak", 200, "https://a.am/?q=1", "changed", "noembed"],
  ["not_embeddable", null, "js_rendered", 200, "https://a.am/x", "changed", "noembed"],
  ["not_embeddable", null, "js_rendered", 200, "https://a.am/?q=1", "changed", "noembed"],
  ["not_embeddable", null, "empty", 200, "https://a.am/x", "changed", "noembed"],
  ["not_embeddable", null, "empty", 200, "https://a.am/?q=1", "changed", "noembed"],
  ["not_embeddable", null, "noresults", 200, "https://a.am/x", "changed", "noembed"],
  ["not_embeddable", null, "noresults", 200, "https://a.am/?q=1", "changed", "noembed"],
  ["not_embeddable", "redirected_home", null, 200, "https://a.am/x", "changed", "noembed"],
  ["not_embeddable", "redirected_home", null, 200, "https://a.am/?q=1", "changed", "noembed"],
  ["not_embeddable", "redirected_home", "match", 200, "https://a.am/x", "changed", "noembed"],
  ["not_embeddable", "redirected_home", "match", 200, "https://a.am/?q=1", "changed", "noembed"],
  ["not_embeddable", "redirected_home", "mismatch", 200, "https://a.am/x", "changed", "noembed"],
  ["not_embeddable", "redirected_home", "mismatch", 200, "https://a.am/?q=1", "changed", "noembed"],
  ["not_embeddable", "redirected_home", "weak", 200, "https://a.am/x", "changed", "noembed"],
  ["not_embeddable", "redirected_home", "weak", 200, "https://a.am/?q=1", "changed", "noembed"],
  ["not_embeddable", "redirected_home", "js_rendered", 200, "https://a.am/x", "changed", "noembed"],
  ["not_embeddable", "redirected_home", "js_rendered", 200, "https://a.am/?q=1", "changed", "noembed"],
  ["not_embeddable", "redirected_home", "empty", 200, "https://a.am/x", "changed", "noembed"],
  ["not_embeddable", "redirected_home", "empty", 200, "https://a.am/?q=1", "changed", "noembed"],
  ["not_embeddable", "redirected_home", "noresults", 200, "https://a.am/x", "changed", "noembed"],
  ["not_embeddable", "redirected_home", "noresults", 200, "https://a.am/?q=1", "changed", "noembed"],
  ["not_embeddable", "not_found_page", null, 200, "https://a.am/x", "changed", "noembed"],
  ["not_embeddable", "not_found_page", null, 200, "https://a.am/?q=1", "changed", "noembed"],
  ["not_embeddable", "not_found_page", "match", 200, "https://a.am/x", "changed", "noembed"],
  ["not_embeddable", "not_found_page", "match", 200, "https://a.am/?q=1", "changed", "noembed"],
  ["not_embeddable", "not_found_page", "mismatch", 200, "https://a.am/x", "changed", "noembed"],
  ["not_embeddable", "not_found_page", "mismatch", 200, "https://a.am/?q=1", "changed", "noembed"],
  ["not_embeddable", "not_found_page", "weak", 200, "https://a.am/x", "changed", "noembed"],
  ["not_embeddable", "not_found_page", "weak", 200, "https://a.am/?q=1", "changed", "noembed"],
  ["not_embeddable", "not_found_page", "js_rendered", 200, "https://a.am/x", "changed", "noembed"],
  ["not_embeddable", "not_found_page", "js_rendered", 200, "https://a.am/?q=1", "changed", "noembed"],
  ["not_embeddable", "not_found_page", "empty", 200, "https://a.am/x", "changed", "noembed"],
  ["not_embeddable", "not_found_page", "empty", 200, "https://a.am/?q=1", "changed", "noembed"],
  ["not_embeddable", "not_found_page", "noresults", 200, "https://a.am/x", "changed", "noembed"],
  ["not_embeddable", "not_found_page", "noresults", 200, "https://a.am/?q=1", "changed", "noembed"],
  ["not_embeddable", "parked_or_placeholder", null, 200, "https://a.am/x", "changed", "noembed"],
  ["not_embeddable", "parked_or_placeholder", null, 200, "https://a.am/?q=1", "changed", "noembed"],
  ["not_embeddable", "parked_or_placeholder", "match", 200, "https://a.am/x", "changed", "noembed"],
  ["not_embeddable", "parked_or_placeholder", "match", 200, "https://a.am/?q=1", "changed", "noembed"],
  ["not_embeddable", "parked_or_placeholder", "mismatch", 200, "https://a.am/x", "changed", "noembed"],
  ["not_embeddable", "parked_or_placeholder", "mismatch", 200, "https://a.am/?q=1", "changed", "noembed"],
  ["not_embeddable", "parked_or_placeholder", "weak", 200, "https://a.am/x", "changed", "noembed"],
  ["not_embeddable", "parked_or_placeholder", "weak", 200, "https://a.am/?q=1", "changed", "noembed"],
  ["not_embeddable", "parked_or_placeholder", "js_rendered", 200, "https://a.am/x", "changed", "noembed"],
  ["not_embeddable", "parked_or_placeholder", "js_rendered", 200, "https://a.am/?q=1", "changed", "noembed"],
  ["not_embeddable", "parked_or_placeholder", "empty", 200, "https://a.am/x", "changed", "noembed"],
  ["not_embeddable", "parked_or_placeholder", "empty", 200, "https://a.am/?q=1", "changed", "noembed"],
  ["not_embeddable", "parked_or_placeholder", "noresults", 200, "https://a.am/x", "changed", "noembed"],
  ["not_embeddable", "parked_or_placeholder", "noresults", 200, "https://a.am/?q=1", "changed", "noembed"],
  ["not_image", null, null, 200, "https://a.am/x", "ok", ""],
  ["not_image", null, null, 200, "https://a.am/?q=1", "ok", ""],
  ["not_image", null, "match", 200, "https://a.am/x", "ok", ""],
  ["not_image", null, "match", 200, "https://a.am/?q=1", "ok", ""],
  ["not_image", null, "mismatch", 200, "https://a.am/x", "changed", "mismatch"],
  ["not_image", null, "mismatch", 200, "https://a.am/?q=1", "unverified", "weak"],
  ["not_image", null, "weak", 200, "https://a.am/x", "unverified", "weak"],
  ["not_image", null, "weak", 200, "https://a.am/?q=1", "unverified", "weak"],
  ["not_image", null, "js_rendered", 200, "https://a.am/x", "unverified", "js"],
  ["not_image", null, "js_rendered", 200, "https://a.am/?q=1", "unverified", "js"],
  ["not_image", null, "empty", 200, "https://a.am/x", "unverified", "js"],
  ["not_image", null, "empty", 200, "https://a.am/?q=1", "unverified", "js"],
  ["not_image", null, "noresults", 200, "https://a.am/x", "changed", "noresults"],
  ["not_image", null, "noresults", 200, "https://a.am/?q=1", "changed", "noresults"],
  ["not_image", "redirected_home", null, 200, "https://a.am/x", "changed", "home"],
  ["not_image", "redirected_home", null, 200, "https://a.am/?q=1", "changed", "home"],
  ["not_image", "redirected_home", "match", 200, "https://a.am/x", "changed", "home"],
  ["not_image", "redirected_home", "match", 200, "https://a.am/?q=1", "changed", "home"],
  ["not_image", "redirected_home", "mismatch", 200, "https://a.am/x", "changed", "home"],
  ["not_image", "redirected_home", "mismatch", 200, "https://a.am/?q=1", "changed", "home"],
  ["not_image", "redirected_home", "weak", 200, "https://a.am/x", "changed", "home"],
  ["not_image", "redirected_home", "weak", 200, "https://a.am/?q=1", "changed", "home"],
  ["not_image", "redirected_home", "js_rendered", 200, "https://a.am/x", "changed", "home"],
  ["not_image", "redirected_home", "js_rendered", 200, "https://a.am/?q=1", "changed", "home"],
  ["not_image", "redirected_home", "empty", 200, "https://a.am/x", "changed", "home"],
  ["not_image", "redirected_home", "empty", 200, "https://a.am/?q=1", "changed", "home"],
  ["not_image", "redirected_home", "noresults", 200, "https://a.am/x", "changed", "noresults"],
  ["not_image", "redirected_home", "noresults", 200, "https://a.am/?q=1", "changed", "noresults"],
  ["not_image", "not_found_page", null, 200, "https://a.am/x", "changed", "404"],
  ["not_image", "not_found_page", null, 200, "https://a.am/?q=1", "changed", "404"],
  ["not_image", "not_found_page", "match", 200, "https://a.am/x", "changed", "404"],
  ["not_image", "not_found_page", "match", 200, "https://a.am/?q=1", "changed", "404"],
  ["not_image", "not_found_page", "mismatch", 200, "https://a.am/x", "changed", "404"],
  ["not_image", "not_found_page", "mismatch", 200, "https://a.am/?q=1", "changed", "404"],
  ["not_image", "not_found_page", "weak", 200, "https://a.am/x", "changed", "404"],
  ["not_image", "not_found_page", "weak", 200, "https://a.am/?q=1", "changed", "404"],
  ["not_image", "not_found_page", "js_rendered", 200, "https://a.am/x", "changed", "404"],
  ["not_image", "not_found_page", "js_rendered", 200, "https://a.am/?q=1", "changed", "404"],
  ["not_image", "not_found_page", "empty", 200, "https://a.am/x", "changed", "404"],
  ["not_image", "not_found_page", "empty", 200, "https://a.am/?q=1", "changed", "404"],
  ["not_image", "not_found_page", "noresults", 200, "https://a.am/x", "changed", "noresults"],
  ["not_image", "not_found_page", "noresults", 200, "https://a.am/?q=1", "changed", "noresults"],
  ["not_image", "parked_or_placeholder", null, 200, "https://a.am/x", "gone", "parked"],
  ["not_image", "parked_or_placeholder", null, 200, "https://a.am/?q=1", "gone", "parked"],
  ["not_image", "parked_or_placeholder", "match", 200, "https://a.am/x", "gone", "parked"],
  ["not_image", "parked_or_placeholder", "match", 200, "https://a.am/?q=1", "gone", "parked"],
  ["not_image", "parked_or_placeholder", "mismatch", 200, "https://a.am/x", "gone", "parked"],
  ["not_image", "parked_or_placeholder", "mismatch", 200, "https://a.am/?q=1", "gone", "parked"],
  ["not_image", "parked_or_placeholder", "weak", 200, "https://a.am/x", "gone", "parked"],
  ["not_image", "parked_or_placeholder", "weak", 200, "https://a.am/?q=1", "gone", "parked"],
  ["not_image", "parked_or_placeholder", "js_rendered", 200, "https://a.am/x", "gone", "parked"],
  ["not_image", "parked_or_placeholder", "js_rendered", 200, "https://a.am/?q=1", "gone", "parked"],
  ["not_image", "parked_or_placeholder", "empty", 200, "https://a.am/x", "gone", "parked"],
  ["not_image", "parked_or_placeholder", "empty", 200, "https://a.am/?q=1", "gone", "parked"],
  ["not_image", "parked_or_placeholder", "noresults", 200, "https://a.am/x", "changed", "noresults"],
  ["not_image", "parked_or_placeholder", "noresults", 200, "https://a.am/?q=1", "changed", "noresults"],
];

const fixtureDir = (t: import("node:test").TestContext): string => {
  const dir = mkdtempSync(join(tmpdir(), "audit-links-"));
  const files: Record<string, keyof typeof A.paths> = { projects: "projects", connections: "connections", raw: "connectionsRaw", register: "register", notices: "notices" };
  const saved = { ...A.paths };
  for (const [name, key] of Object.entries(files)) {
    A.paths[key] = join(dir, `${name}.json`);
    writeFileSync(A.paths[key], JSON.stringify(FX[name]));
  }
  A.paths.status = join(dir, "link_status.json");
  A.paths.cache = join(dir, "link_audit.json");
  const now = clock.now;
  clock.now = () => new Date(2026, 10, 8);
  t.mock.method(console, "log", () => undefined);
  t.after(() => {
    Object.assign(A.paths, saved);
    clock.now = now;
  });
  return dir;
};

const toEntry = (e: Record<string, any>): A.Entry => ({
  kinds: new Set(e["kinds"]), projects: new Map(Object.entries(e["projects"])), expect: new Set(e["expect"]), who: new Set(e["who"] ?? []), soft: e["soft"],
});

test("collect gathers every shown URL with its kinds, projects, expected strings and who", (t) => {
  fixtureDir(t);
  const entries = A.collect();
  const got = Object.fromEntries([...entries].map(([u, e]) => [u, { kinds: [...e.kinds].sort(), projects: [...e.projects.keys()].sort(), expect: [...e.expect].sort(), who: [...e.who].sort(), soft: e.soft }]));
  assert.deepEqual(got, EXP["entries"]);
  assert.deepEqual([...entries.keys()], Object.keys(EXP["entries"]), "first-seen order is kept");
  assert.equal(entries.has("ftp://nope"), false);
  assert.equal(entries.has("https://google.com/search?q=x"), false);
});

test("court_records and crawled_records read the case index, the crawl rows, the register and the bulletin", (t) => {
  fixtureDir(t);
  const entries = A.collect();
  assert.deepEqual(Object.fromEntries(A.courtRecords(entries)), EXP["court"]);
  assert.deepEqual([...A.crawledRecords()].sort(), EXP["crawled"]);
  assert.equal(A.courtIndex().get("ԵԴ/777"), "777");
});

test("export writes the status file Python writes: checked links, court and crawled records trusted", (t) => {
  fixtureDir(t);
  A.exportStatus(null, new Map(Object.entries(FX["cache"])));
  const text = readFileSync(A.paths.status, "utf8");
  const parsed = JSON.parse(text);
  assert.match(parsed["generated"], /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(parsed["links"], EXP["links"]);
  assert.deepEqual(Object.keys(parsed["links"]), Object.keys(EXP["links"]));
  assert.equal(text.slice(text.indexOf('"links"')), `"links"${EXP["bytes_after_generated"]}`, "compact separators, no trailing newline");
  assert.equal(parsed["generated"], "2026-11-08");
});

test("export without a cache marks every link unchecked", (t) => {
  fixtureDir(t);
  A.exportStatus();
  const links = JSON.parse(readFileSync(A.paths.status, "utf8"))["links"];
  assert.equal(links["https://src2.am/x"], "unverified:unchecked:");
  assert.equal(links["https://datalex.am/?x=1&case_id=777"], "ok");
});

test("read_status splits url -> status:reason:checked, keeping colons in the last field", (t) => {
  const dir = fixtureDir(t);
  assert.equal(A.readStatus().size, 0);
  A.paths.status = join(dir, "read.json");
  writeFileSync(A.paths.status, JSON.stringify(FX["link_status"]));
  assert.deepEqual(Object.fromEntries(A.readStatus()), EXP["read_status"]);
  assert.deepEqual(A.readStatus().get("https://a/"), ["ok", "", ""]);
  assert.deepEqual(A.readStatus().get("https://d/"), ["unverified", "x", "y:z"]);
});

test("status_of collapses a record the way Python does, for every verdict/page/content combination", () => {
  for (const [verdict, page, content, status, url, st, reason] of STATUS_ROWS) {
    const r: Record<string, unknown> = { verdict, status };
    if (page) r["page"] = page;
    if (content) r["content"] = content;
    assert.deepEqual(A.statusOf(r, url), [st, reason], JSON.stringify([verdict, page, content, status, url]));
  }
  assert.equal(STATUS_ROWS.length, 672);
});

test("status_of lets the browser verdict win, and its page/content replace the first pass's", () => {
  for (const [r, url, want] of EXP["status_of_browser"]) assert.deepEqual(A.statusOf(r, url), want);
});

test("expect_verdict: long ids match as substrings, short names only as whole words, words by ratio", () => {
  const text = "Case ԵԴ/501/2023 filed. Company ԱԿՄԵ ՍՊԸ tax 00144692 and Ա.Ս.Ռ team ԱՍՌ here";
  for (const [expect, want] of EXP["expect_verdict"]) {
    const got = A.expectVerdict(text, new Set(expect as string[]));
    if (expect.length > 1 && "matched_on" in got) got["matched_on"] = true;
    assert.deepEqual(got, want, JSON.stringify(expect));
  }
});

test("judge_page: soft 404s, parked pages, JavaScript shells and content checks", () => {
  for (const [url, final, html, e, want] of EXP["judge"]) assert.deepEqual(A.judgePage(url, toEntry(e), html, final), want, html.slice(0, 40));
});

test("landed_home: a deep link that ends on the site root is a soft 404", () => {
  const cases: [string, string, boolean][] = [["https://a.am/deep/x", "https://a.am/", true], ["https://a.am/", "https://a.am/", false],
    ["https://a.am/x?q=1", "https://a.am/hy", true], ["https://a.am/en/home", "https://a.am/index.html", false], ["https://a.am/x", "https://a.am/?s=1", false],
    ["https://a.am", "https://a.am/ru/", false], ["https://a.am/x", "https://a.am/index.php", true], ["https://a.am/x", "https://a.am/home/", true],
    ["https://a.am/x", "https://a.am/homes", false]];
  for (const [a, b, want] of cases) assert.equal(A.landedHome(a, b), want, `${a} -> ${b}`);
});

test("pool_map yields in input order with at most `limit` calls in flight", async () => {
  let inFlight = 0;
  let peak = 0;
  const out: number[] = [];
  for await (const x of A.poolMap([5, 1, 4, 2, 3], 2, async (n) => {
    peak = Math.max(peak, ++inFlight);
    await new Promise((r) => setTimeout(r, n * 5));
    inFlight--;
    return n * 10;
  })) out.push(x);
  assert.deepEqual(out, [50, 10, 40, 20, 30]);
  assert.equal(peak, 2);
  const failing = A.poolMap([1, 2], 2, async (n) => {
    if (n === 2) throw new Error("boom");
    return n;
  });
  assert.equal((await failing.next()).value, 1);
  await assert.rejects(failing.next(), /boom/);
});

const respond = (t: import("node:test").TestContext, pages: Record<string, { status?: number; body?: string; type?: string } | Error>): string[] => {
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    asked.push(url);
    const page = pages[url];
    if (page === undefined) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
    if (page instanceof Error) throw page;
    return new Response(page.body ?? "", { status: page.status ?? 200, headers: { "Content-Type": page.type ?? "text/html" } });
  });
  return asked;
};

const filler = "<p>" + "lorem ipsum dolor sit amet ".repeat(30) + "</p>";

test("audit judges a page that answered, records what it was cited for and when it was checked", async (t) => {
  fixtureDir(t);
  respond(t, { "https://a1.am/p": { body: `<h1>Nor Avan Residential Complex</h1>${filler}` }, "https://a2.am/p": { status: 404 }, "https://a3.am/p": { body: "<p>ok</p>", type: "text/html" } });
  const project = { id: "p1", title: "Nor Avan Complex", address: "Komitas 12, Yerevan", developer: "Acme Group" };
  const e = { ...toEntry({ kinds: ["source"], projects: {}, expect: [], who: ["Acme"], soft: false }), projects: new Map([["p1", project]]) };
  assert.deepEqual(await A.audit("https://a1.am/p", e), { status: 200, final_url: "https://a1.am/p", verdict: "ok", content: "match", matched: "p1", matched_on: "title",
    evidence: "2/2 words of title", kinds: ["source"], projects: ["p1"], n_projects: 1, who: ["Acme"], checked: "2026-11-08" });
  const missing = await A.audit("https://a2.am/p", e);
  assert.deepEqual([missing["status"], missing["verdict"]], [404, "missing"]);
  assert.equal("content" in missing, false);
  const image = await A.audit("https://a3.am/p", toEntry({ kinds: ["image"], projects: {}, expect: [], who: [], soft: false }));
  assert.equal(image["verdict"], "not_image");
});

test("audit: unresolvable hosts are dns, YouTube goes through oEmbed", async (t) => {
  fixtureDir(t);
  const asked = respond(t, { "https://www.youtube.com/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3Dabcdefghijk": { status: 401 } });
  const gone = await A.audit("https://nowhere.example/p", toEntry({ kinds: ["website"], projects: {}, expect: [], who: [], soft: false }));
  assert.deepEqual([gone["status"], gone["verdict"]], [null, "dns"]);
  const video = await A.audit("https://www.youtube.com/watch?v=abcdefghijk", toEntry({ kinds: ["video"], projects: {}, expect: [], who: [], soft: false }));
  assert.deepEqual([video["status"], video["verdict"], video["kinds"]], [401, "not_embeddable", ["video"]]);
  assert.equal(asked.length, 2);
});

test("run checks only what is not cached, saves the cache and exports the status", async (t) => {
  fixtureDir(t);
  const asked = respond(t, { "https://news.am/a": { body: `<p>Acme delays handover</p>${filler}` } });
  writeFileSync(A.paths.cache, JSON.stringify({ "https://src.am/p/1": { verdict: "ok", status: 200, content: "match", checked: "2026-10-01" } }));
  await A.run({ kinds: "evidence", only: "news.am", recheck: false, workers: 2, export: false });
  assert.deepEqual(asked, ["https://news.am/a"]);
  const cache = JSON.parse(readFileSync(A.paths.cache, "utf8"));
  assert.deepEqual(Object.keys(cache), ["https://src.am/p/1", "https://news.am/a"]);
  assert.deepEqual([cache["https://news.am/a"]["verdict"], cache["https://news.am/a"]["content"]], ["ok", "match"]);
  assert.equal(existsSync(A.paths.status), true);
  assert.equal(JSON.parse(readFileSync(A.paths.status, "utf8"))["links"]["https://news.am/a"], "ok");
  assert.equal(JSON.parse(readFileSync(A.paths.status, "utf8"))["links"]["https://src.am/p/1"], "ok");
  assert.match(readFileSync(A.paths.cache, "utf8"), /^\{"https:\/\/src\.am\/p\/1":\{"verdict":"ok"/, "compact JSON");
});

test("main --export only rewrites the status file", async (t) => {
  fixtureDir(t);
  const asked = respond(t, {});
  assert.equal(await A.main(["--export"]), 0);
  assert.equal(asked.length, 0);
  assert.equal(existsSync(A.paths.status), true);
});
