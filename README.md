# Mapa de Campo — visualizador de GeoPDF para Android

Aplicativo web instalável (PWA) para usar em campo um mapa em PDF
georreferenciado (GeoPDF), no estilo de um visualizador de mapas offline:
importa o PDF do aparelho, mostra sua posição por GPS sobre o mapa,
marcadores, medição de distância/área e gravação de trilha.

**Privacidade:** não há servidor. O PDF importado, os marcadores, as
trilhas e a calibração ficam guardados apenas no aparelho (IndexedDB do
navegador). As bibliotecas de leitura de PDF (PDF.js 3.11.174 e
pdf-lib 1.17.1) já vêm dentro do pacote, na pasta `vendor/` — o
aplicativo não depende de nenhum CDN e funciona offline depois da
instalação.

## Arquivos

| Arquivo | Para que serve |
|---|---|
| `index.html` | Tela do aplicativo |
| `app.js` | Toda a lógica (GeoPDF, GPS, marcadores, medição, trilhas) |
| `style.css` | Visual, pensado primeiro para celular Android |
| `manifest.webmanifest` | Dados de instalação do PWA (nome, ícones) |
| `sw.js` | Service worker: guarda o app e as bibliotecas para uso offline |
| `icons/` | Ícones do aplicativo (192, 512 e maskable) |
| `vendor/` | Bibliotecas locais de leitura de PDF (PDF.js e pdf-lib) — hospedar junto, sem alterar |

## 1. Hospedar os arquivos

O aplicativo precisa ser aberto por **HTTPS** (ou `localhost`) para o
Android permitir instalação, GPS e funcionamento offline. Abrir o
`index.html` direto da memória do celular (`file://`) não instala e o
GPS não funciona.

Opção simples e gratuita — GitHub Pages na sua própria conta:

1. Crie um repositório novo no seu GitHub (por exemplo, `mapa-de-campo`).
2. Envie **o conteúdo** desta pasta (não a pasta em si) para a raiz do
   repositório: `index.html`, `app.js`, `style.css`,
   `manifest.webmanifest`, `sw.js` e as pastas `icons/` e `vendor/`.
3. No repositório, vá em **Settings → Pages** e publique a partir da
   branch principal (pasta raiz `/`).
4. Aguarde alguns minutos e abra o endereço publicado
   (`https://SEU-USUARIO.github.io/mapa-de-campo/`) no Chrome do Android.

Qualquer outra hospedagem de arquivos estáticos com HTTPS também serve
(Netlify, Cloudflare Pages, servidor da empresa etc.). Não é preciso
nenhum servidor de aplicação nem banco de dados.

> Importante: hospede na **sua** conta. Este aplicativo é independente e
> não altera nenhum outro site ou projeto.

## 2. Instalar no Android

1. Abra o endereço hospedado no **Chrome** do Android (com internet na
   primeira vez, para o navegador guardar o aplicativo para uso offline).
2. Toque no menu **⋮** do Chrome → **Instalar aplicativo** (ou
   **Adicionar à tela inicial**). Se aparecer o botão “Instalar
   aplicativo” dentro do próprio app, pode usar ele.
3. Abra pelo ícone **Mapa de Campo** na tela inicial: ele abre em tela
   cheia, como um aplicativo comum.

## 3. Levar o mapa (GeoPDF de 55,2 MB) para o celular

O PDF **não** vai dentro do aplicativo nem para nenhum servidor: ele é
importado do próprio aparelho. Para transferir o
`AVENZA_GERAL_2026_01.pdf` do computador para o Android, use o que for
mais fácil: cabo USB (pasta Download), Google Drive, cartão de memória,
Bluetooth ou compartilhamento por Wi-Fi. Confira se o arquivo chegou
inteiro (55,2 MB).

Depois, no aplicativo:

1. Toque em **Importar GeoPDF** e escolha o arquivo no seletor do
   Android.
2. Aguarde a primeira abertura (arquivo grande pode levar alguns
   segundos). O mapa fica guardado no aparelho e reabre sozinho nas
   próximas vezes, mesmo sem internet.
3. Se aparecer “Georreferenciamento ativo”, o GPS já cai no lugar certo.
   Se não, use a calibração manual (aba **Mais**): toque em 2 ou 3
   pontos conhecidos do mapa e informe a latitude/longitude de cada um.
   Prefira pontos bem afastados entre si (cantos opostos, por exemplo);
   com 3 pontos o resultado costuma ser melhor.

Na aba **Mais** há o botão **Pedir armazenamento permanente**: use-o
para reduzir o risco de o Android apagar o mapa guardado quando faltar
espaço. Mesmo assim, mantenha uma cópia do PDF fora do aplicativo
(na pasta Download, por exemplo).

## 4. Permissão de GPS

1. Toque no botão **◎** no mapa.
2. Quando o Android/Chrome pedir permissão de localização, escolha
   **Permitir** (de preferência “precisa”, se perguntar).
3. Se negou sem querer: Chrome → menu ⋮ → Configurações →
   Configurações do site → Localização → permita para o endereço do
   aplicativo, e toque no ◎ de novo.

O ponto azul é sua posição; o círculo em volta é a precisão estimada.
Se você estiver fora da área do mapa, aparece o aviso “Você está fora
da área deste mapa”. Ative **Seguir minha posição** (aba Mapa) para o
mapa acompanhar você.

## 5. Uso em campo (offline)

Depois da primeira abertura com internet e da importação do PDF, tudo
funciona sem sinal: mapa, GPS, marcadores, medição e trilhas. Antes de
sair, faça um teste rápido em modo avião para confirmar que o mapa
reabre e o GPS posiciona.

Funções:

- **Mapa:** arrastar, pinça para zoom, botões +/−, enquadrar página,
  tocar num ponto mostra as coordenadas dele.
- **Pontos:** marcar na posição GPS, tocando no mapa ou pressionando e
  segurando; nome e observação; lista com “Ver” e “Excluir”; exportar
  **GeoJSON** e **KML**.
- **Medir:** distância e área tocando pontos no mapa, com desfazer e
  limpar. Distância em m/km, área em m²/ha/km².
- **Trilha:** gravar o caminho pelo GPS (distância e tempo ao vivo),
  salvar e exportar em **GPX**. Se o app fechar no meio, a trilha em
  andamento é recuperada na próxima abertura.
- **Ir para coordenada:** latitude/longitude digitadas (aceita vírgula
  decimal, ex.: `-21,5500`).

## Limitações conhecidas

- Mostra a **primeira página** do PDF. GeoPDFs de mapa costumam ter uma
  página só; se o seu tiver várias, as demais não aparecem nesta versão.
- Lê o georreferenciamento no padrão ISO 32000 (dicionário
  `/VP`/`/Measure` com `/GPTS`, `/LPTS`, `/GCS`). Arquivos em formatos
  proprietários antigos (ex.: GeoPDF com dicionários de fabricante sem
  `/GPTS`) podem não ser lidos automaticamente — nesse caso, use a
  calibração manual.
- A transformação página ↔ latitude/longitude usa os pontos de registro
  do arquivo (homografia com 4 pontos; afim/similaridade nos demais
  casos). É uma aproximação muito boa para uso em campo, mas não
  substitui um levantamento topográfico.
- Arquivos muito grandes (como os 55,2 MB) ocupam memória ao abrir e ao
  dar zoom fundo; em aparelhos com pouca RAM a primeira abertura pode
  demorar e o zoom extremo pode ficar lento. O desenho é feito só da
  área visível da tela para economizar memória.
- O GPS depende do aparelho e do céu aberto; em mata fechada ou dentro
  de construções a precisão cai. Com a tela desligada por muito tempo, o
  Android pode pausar o navegador e a gravação de trilha pode ficar com
  pontos espaçados — para trilhas longas, mantenha o app aberto e, se
  possível, a tela ligada.
- Os dados ficam no armazenamento do navegador daquele endereço: se
  você desinstalar o app, limpar os dados do Chrome ou trocar o
  endereço de hospedagem, o mapa guardado, marcadores e trilhas somem.
  Exporte GeoJSON/KML/GPX do que for importante.
- PDF protegido por senha não abre.
