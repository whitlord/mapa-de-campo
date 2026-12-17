# Mapa de Campo v2 — satélite, talhões e GeoPDF para Android

Aplicativo web instalável (PWA), independente, para usar em campo:
abre direto no **mapa de satélite**, com busca de fazenda/talhão no topo,
talhões desenhados e rotulados, GPS, desenho, medição, trilhas,
satélite offline e o **GeoPDF sobreposto ao satélite** com transparência.

Como hoje você só tem o PDF do mapa, o caminho principal é este:
importe o GeoPDF uma vez; ele aparece sobre o satélite alinhado pelos
limites geográficos lidos do arquivo, e o app tenta extrair os textos
(nomes/códigos) escritos no PDF para você buscar e tocar e ir até o
rótulo. Esses rótulos são só textos lidos do PDF, não polígonos.
Quando você conseguir Shape, KML, KMZ ou GeoJSON dos talhões, importe
na aba **Mais** ou pelo botão **Importar talhões**: aí os polígonos,
a lista de fazendas e a busca por talhão funcionam de verdade.

**Privacidade:** não há servidor do app. PDF, talhões, marcadores,
desenhos, trilhas, calibração e PDFs gerados ficam no aparelho
(IndexedDB). Só os blocos do mapa de satélite/ruas são buscados na
internet quando você navega ou baixa uma área offline. As bibliotecas
(Leaflet, PDF.js e pdf-lib) já vêm dentro do pacote, em `vendor/`;
nenhum CDN é usado em tempo de execução.

## O que a v2 faz

- **Mapa:** satélite ou ruas, busca de fazenda/talhão/rótulo do PDF no
  topo, camadas (talhões, rótulos, marcadores, desenhos, trilhas,
  GeoPDF), GPS com ponto e precisão, norte/enquadrar e alternância
  **Satélite | GeoPDF**.
- **GeoPDF sobre o satélite:** a página é renderizada em resolução
  limitada (máx. 2048 px no maior lado, para não estourar a memória do
  celular), alinhada pelos limites geográficos, com ligar/desligar e
  controle de transparência. Se a sobreposição falhar, o modo GeoPDF
  continua funcionando.
- **Rótulos do PDF:** textos extraíveis são convertidos para
  latitude/longitude e listados em **Fazendas → Rótulos lidos do PDF**,
  com busca no topo. Se os nomes forem imagem (sem texto extraível),
  o app avisa e mantém GeoPDF + importação vetorial como caminho.
- **Diagnóstico de posição:** ao importar, o app mostra os limites
  lidos do GeoPDF (latitude/longitude mínima e máxima). Se o GPS
  estiver fora, mostra distância e direção aproximadas até a borda e
  o botão **Ver no satélite**.
- **Fazendas:** lista pesquisável agrupada por fazenda, com código,
  área total e nº de talhões; ficha com área, talhões, status do
  satélite offline, ver no mapa, rota até a fazenda, PDF da fazenda,
  baixar satélite e exportar GeoJSON/KML.
- **Desenhar:** ponto, linha com distância, polígono com área,
  retângulo, círculo e texto sobre o satélite; desenhos salvos, com
  lista, excluir e exportar GeoJSON/KML. Marcadores, medição no
  GeoPDF e trilha GPS continuam funcionando.
- **Offline:** baixar satélite da área atual, de todas as fazendas ou
  de uma fazenda, em qualidade leve (zoom 12–15), padrão (13–17) ou
  detalhado (14–18), com estimativa de blocos/tamanho, progresso,
  cancelar, status por fazenda e apagar download. Limite de 5.000
  blocos por download.
- **Mais:** camadas, importar Shape ZIP/KMZ/KML/GeoJSON, importar
  GeoPDF, PDFs gerados (abrir/baixar/excluir), arquivo único de
  reserva, calibração manual, armazenamento permanente e instalação.

## Arquivos

| Arquivo | Para que serve |
|---|---|
| `index.html` | Tela do aplicativo |
| `app.js` | GeoPDF, GPS, marcadores, medição, trilhas e calibração |
| `v2.js` | Satélite, talhões, busca, desenho, offline, reserva e rótulos do PDF |
| `style.css` | Visual, pensado primeiro para celular Android |
| `manifest.webmanifest` | Dados de instalação do PWA |
| `sw.js` | Service worker: app offline e cache dos blocos de satélite |
| `icons/` | Ícones do aplicativo |
| `vendor/` | Bibliotecas locais (Leaflet, PDF.js, pdf-lib) — hospedar junto |

## Atualizar a versão que já está no seu GitHub

No repositório `mapa-de-campo`, use **Add file → Upload files** e envie
por cima (substituindo) estes arquivos, mantendo as pastas:

- `index.html`
- `app.js`
- `v2.js` (novo)
- `style.css`
- `sw.js`
- `manifest.webmanifest`
- `README.md`
- `vendor/LEIA-ME.txt`
- `vendor/leaflet.js` (novo)
- `vendor/leaflet.css` (novo)
- `vendor/leaflet-LICENSE.txt` (novo)
- `vendor/images/layers.png` (novo)
- `vendor/images/layers-2x.png` (novo)
- `vendor/images/marker-icon.png` (novo)
- `vendor/images/marker-icon-2x.png` (novo)
- `vendor/images/marker-shadow.png` (novo)

Os ícones e as bibliotecas de PDF não mudaram. Depois clique em
**Commit changes** (Confirmar alterações), espere alguns minutos,
abra o app no celular **com internet**, feche e abra de novo: o
rótulo **v2** ao lado do nome confirma a atualização. Seus dados
guardados (GeoPDF, marcadores, trilhas e calibração) são mantidos.

## Hospedar do zero (se ainda não hospedou)

O app precisa ser aberto por **HTTPS** para instalar, usar GPS e
funcionar offline. No GitHub Pages da sua conta: crie o repositório,
envie **o conteúdo** desta pasta para a raiz, ative
**Settings → Pages** a partir da branch principal (pasta `/`) e abra
o endereço publicado no Chrome do Android.

## Instalar no Android

1. Abra o endereço hospedado no **Chrome**, com internet.
2. Menu **⋮** → **Instalar aplicativo** ou **Adicionar à tela inicial**.
3. Abra pelo ícone **Mapa de Campo**: ele abre direto no satélite,
   com a busca no topo.

## Importar seus dados

- **GeoPDF:** botão **Importar GeoPDF**. Confira os limites lidos e a
  mensagem de georreferenciamento. O mapa fica guardado e reabre
  sozinho; a camada sobre o satélite pode ser ligada/desligada e
  ajustada na transparência, na aba **Mapa**.
- **Talhões:** botão **Importar talhões**. Aceita GeoJSON, KML, KMZ e
  Shape em ZIP (`.shp` + `.dbf` + `.prj` se tiver). Propriedades como
  fazenda, código, talhão e área são reconhecidas em português e
  inglês; se a área não vier no arquivo, ela é calculada do polígono.
  Shape em UTM (SIRGAS 2000/WGS84) é convertido para latitude/longitude.
- **Reserva:** em **Mais**, exporte/importe um JSON com talhões,
  marcadores, desenhos, trilhas e calibração. O binário do GeoPDF e
  os blocos de satélite offline **não** vão na reserva.

## Satélite offline e termos das imagens

Baixe só a área que você vai usar, de preferência no Wi-Fi. As imagens
são da Esri (World Imagery) e as ruas do OpenStreetMap, com a
atribuição mostrada no mapa. Respeite os termos de uso dessas fontes:
o download em massa para redistribuir ou montar outro serviço não é
permitido; aqui é só para uso em campo no seu aparelho. Antes de
sair, teste em modo avião se o mapa reabre e o GPS posiciona.

## Limitações conhecidas

- Sem Shape/KML/GeoJSON, não há polígonos nem busca verdadeira por
  talhão: há o GeoPDF sobre o satélite e os rótulos de texto lidos
  do PDF, quando o arquivo tem texto extraível.
- A sobreposição do GeoPDF é uma imagem alinhada pelos limites
  geográficos; em mapas muito rotacionados ela é aproximada. O modo
  GeoPDF mostra a página original sem essa aproximação.
- Mostra a **primeira página** do PDF e lê o georreferenciamento
  ISO 32000 (`/VP`/`/Measure` com `/GPTS`, `/LPTS`, `/GCS`). Formatos
  proprietários antigos podem exigir a calibração manual.
- Arquivos grandes (55 MB) ocupam memória; a sobreposição usa imagem
  limitada e o modo GeoPDF desenha só a área visível.
- Os dados ficam no armazenamento do navegador daquele endereço:
  desinstalar, limpar os dados do Chrome ou trocar a hospedagem apaga
  mapa guardado, talhões, marcadores, desenhos e trilhas. Exporte a
  reserva e mantenha o PDF original guardado.
- PDF protegido por senha não abre.
