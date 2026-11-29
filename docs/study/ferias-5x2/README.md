# Estudo férias 5x2 (dez/2026)

Otimizador fora do app usado para refazer carros e escala do plano cópia
`56582ce1-51e5-4876-9776-bed5b473319b` (cópia de "Ferias Dez 26"). Requer Python com `ortools` e
`psycopg[binary]`, e `DATABASE_URL` no ambiente.

1. `python extract.py` — lê o plano do banco para `data.json`
2. `python pipeline.py '{"run_cost":1000,"line_chg":100,"keep_bonus":5}' '{"swap":30,"tripper":500,"straight2":600}' v5b`
   — carros (fluxo de custo mínimo por empresa/garagem) + escala (geração de colunas), trocas de cauda
   no terminal, montagem dos veículos → `final_v5b.pkl`
3. `python writer.py final_v5b.pkl "Escala 5x2 (estudo Claude)"` — substitui os blocos do plano cópia e
   cria o plano de escala
4. `cd apps/api && ./node_modules/.bin/tsx ../../docs/study/ferias-5x2/recalc.ts` — recalcula carros e
   escala pelos serviços do app e lista pendências
5. `python csvout.py escala.csv` — jornadas em CSV

Regras modeladas: `base.py` (troca de linha só no início da IDA, garagem por linha, empresas separadas),
`blocks.py` (rendição só no início da IDA, 308 também na VOLTA), `crew.py` (jornada 8h24–10h24, máx. 11h;
dupla pegada com intervalo de 1h a 4h40 e cota por empresa; sem deslocamento a pé).
