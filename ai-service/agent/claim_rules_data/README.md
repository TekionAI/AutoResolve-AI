# Warranty claim rules (#76)

One YAML file per brand, read by `agent/claim_rules.py` and served at
`GET /warranty/claim-rules?brand=&model=&repairType=`. The claim checker
(#78) uses these exact numbers: coverage, allowed labour hours per repair
type, required evidence and the filing deadline.

`hyundai.yaml` is **demo data written for AutoResolve**. It follows the demo
New Vehicle Warranty in `../policies/` (clauses cited as `NVW-x.y`) and is
**not any manufacturer's actual claim manual**. A dealership replaces it with
its OEM's rules.

Lookup order: brand `defaults` -> `repairTypes[<type>]` (matched by name or
alias, any case) -> `models[<model>].repairTypes[<type>]` overrides.
