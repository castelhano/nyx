
# Solver de Veiculos

> Problema atual: Solver de veiculos se mostra muito ineficiente em buscar cenários, especialmente nos estagios iniciais, e resultados são uma mistura gigantesca de linhas num mesmo carro SEM GANHO aparentemente nenhum


Premissas:
1) Mudar de linha num fluxo de operação, mesmo que sem deslocamento ocioso, sem custo "operacioanal" (desgaste com condutor, dificucldade de controle operacional, etc), e deve ocorrer somente com ganho real


Pontos de verificação inicial:
1) Pesos do solver, configurações estão adequados? Parte do problema pode ser apenas penalização baixa da troca que não insentiva solver a manter a linha
2) Base inicial: acredito que hoje o solver nao tem uma construção inicial (ou pelo menos uma eficiente) para servir de base, um ponto que inclusive já quero incluir é flag "Otimizar após corte inicial" semelhante ao solver da escala (mais aqui com definição do stagio, detalho melhor abaixo), e que me permita desmarcar ele para analisar esse corte inicial, como entendo que deveria ser esse corte base:

Etapa 1
- Classifica todas ass viagens por linha, sentido, hora partida
- Inicia blocos somente dentro da linha foco, distribuindo viagens intercalando sentidos
- Existem linhas (390, 308B, 206B, etc) que operam somente em um sentido, acho que nesta etapa já seria importante o solver identificar que vale mais inserir um retorno reservado para a proxima viagem no mesmo sentido do que abrir novo bloco, não sei como seria o fluxo mais performatico / eficiente, me sugira

Etapa 2
- Apos distribuido todas ass viagens olhando somente para linha, tenta otimizar com linhas filhas (308 + 308B por exemplo), otimizar significa ganho real = Reduzir carro com junção

Etapa 3
- Repete mesma ideia da etapa 2 agora olhando para todas as linhas com mesmo ponto final, e segue mesma logica, agrupa somente se conseguir reduzir carro

Este seria o corte inicial, posso escolher na geração que o solver para após cada um destes estagios

A partir daqui, o solver continuaria simulando os cenarios