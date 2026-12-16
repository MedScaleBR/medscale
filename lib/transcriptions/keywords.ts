import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/types/database'

// Vocabulário mandado ao gpt-transcribe (`keywords`) para acertar nomes de
// remédios, exames e termos clínicos. Testado com áudio sintético em
// 2026-12-14: em áudio ruim acertou 26/26 termos com a lista certa contra
// 17–20 sem lista, e sem lista trocou "rivaroxabana" por "varfarina". A ordem
// importa: com o histórico do paciente no começo, a troca sumiu.
//
// Fontes, da mais específica para a mais geral:
//   1. remédios, diagnósticos e exames dos prontuários assinados do paciente;
//   2. termos que o médico cadastrou em Configurações;
//   3. lista da especialidade do perfil;
//   4. lista geral.

// Até 440 termos a OpenAI aceitou sem demorar mais; 300 deixa folga.
export const MAX_KEYWORDS = 300
export const MAX_DOCTOR_KEYWORDS = 100
export const MAX_KEYWORD_LENGTH = 60
// Quantos prontuários assinados do paciente entram no histórico.
const PATIENT_RECORDS_LIMIT = 10

export const BASE_KEYWORDS = [
  // remédios mais receitados
  'dipirona', 'paracetamol', 'ibuprofeno', 'nimesulida', 'diclofenaco', 'cetoprofeno', 'naproxeno', 'tramadol',
  'codeína', 'prednisona', 'prednisolona', 'dexametasona', 'betametasona',
  'amoxicilina', 'amoxicilina com clavulanato', 'azitromicina', 'claritromicina', 'cefalexina', 'ceftriaxona',
  'ciprofloxacino', 'levofloxacino', 'nitrofurantoína', 'fosfomicina', 'sulfametoxazol com trimetoprima',
  'metronidazol', 'fluconazol', 'nistatina', 'aciclovir', 'ivermectina', 'albendazol',
  'losartana', 'valsartana', 'enalapril', 'captopril', 'anlodipino', 'nifedipino', 'hidroclorotiazida',
  'clortalidona', 'indapamida', 'furosemida', 'espironolactona', 'atenolol', 'propranolol', 'carvedilol',
  'metoprolol', 'bisoprolol',
  'sinvastatina', 'atorvastatina', 'rosuvastatina', 'ezetimiba', 'ácido acetilsalicílico', 'clopidogrel',
  'varfarina', 'rivaroxabana', 'apixabana', 'dabigatrana',
  'metformina', 'glibenclamida', 'gliclazida', 'insulina NPH', 'insulina regular', 'insulina glargina',
  'dapagliflozina', 'empagliflozina', 'sitagliptina', 'semaglutida', 'levotiroxina',
  'omeprazol', 'pantoprazol', 'esomeprazol', 'domperidona', 'ondansetrona', 'bromoprida', 'metoclopramida',
  'simeticona', 'escopolamina', 'lactulose',
  'loratadina', 'desloratadina', 'dexclorfeniramina', 'fexofenadina', 'salbutamol', 'budesonida', 'formoterol',
  'montelucaste',
  'sertralina', 'fluoxetina', 'escitalopram', 'paroxetina', 'venlafaxina', 'desvenlafaxina', 'duloxetina',
  'amitriptilina', 'nortriptilina', 'bupropiona', 'trazodona', 'clonazepam', 'alprazolam', 'diazepam',
  'zolpidem', 'quetiapina', 'risperidona', 'carbamazepina', 'ácido valproico', 'topiramato', 'gabapentina',
  'pregabalina', 'ciclobenzaprina',
  'sulfato ferroso', 'ácido fólico', 'colecalciferol', 'vitamina B12', 'cianocobalamina',
  // exames
  'hemograma', 'glicemia de jejum', 'hemoglobina glicada', 'colesterol total e frações', 'triglicerídeos', 'TSH',
  'T4 livre', 'creatinina', 'ureia', 'potássio', 'sódio', 'TGO', 'TGP', 'gama GT', 'PCR', 'VHS', 'EAS',
  'urocultura', 'parasitológico de fezes',
  'eletrocardiograma', 'ecocardiograma', 'raio-X de tórax', 'ultrassonografia', 'tomografia',
  'ressonância magnética', 'mamografia', 'densitometria óssea', 'colonoscopia', 'endoscopia digestiva alta',
  'Holter', 'MAPA', 'teste ergométrico', 'espirometria', 'papanicolau', 'PSA', 'beta-HCG',
  // achados e diagnósticos
  'cefaleia', 'dispneia', 'ortopneia', 'precordialgia', 'palpitação', 'síncope', 'epigastralgia', 'dispepsia',
  'pirose', 'disfagia', 'odinofagia', 'disúria', 'polaciúria', 'hematúria', 'parestesia', 'mialgia',
  'artralgia', 'lombalgia', 'cervicalgia',
  'edema', 'cacifo', 'taquicardia', 'bradicardia', 'sopro', 'estertores crepitantes', 'sibilos', 'roncos',
  'murmúrio vesicular', 'hepatomegalia', 'esplenomegalia', 'linfonodomegalia', 'hiperemia', 'rinorreia',
  'hipertensão arterial sistêmica', 'diabetes mellitus', 'dislipidemia', 'hipotireoidismo', 'hipertireoidismo',
  'DPOC', 'asma', 'doença do refluxo gastroesofágico', 'infecção do trato urinário', 'IVAS', 'CID',
]

type SpecialtyVocabulary = { label: string; match: string[]; terms: string[] }

// `match`: começo de palavra, sem acento — "cardio" pega Cardiologia,
// Cardiologista e "cardio e pneumo". O campo especialidade do perfil é livre.
const SPECIALTIES: SpecialtyVocabulary[] = [
  {
    label: 'Cardiologia',
    match: ['cardio'],
    terms: [
      'insuficiência cardíaca', 'fração de ejeção', 'fibrilação atrial', 'flutter atrial', 'angina',
      'infarto agudo do miocárdio', 'cateterismo', 'angioplastia', 'stent', 'estenose aórtica', 'insuficiência mitral',
      'cardiomiopatia', 'sacubitril com valsartana', 'amiodarona', 'digoxina', 'ivabradina', 'ticagrelor',
      'prasugrel', 'trimetazidina', 'isossorbida', 'hidralazina', 'NT-proBNP', 'BNP', 'troponina',
      'cintilografia miocárdica', 'angiotomografia de coronárias', 'ecocardiograma transtorácico',
      'dispneia paroxística noturna', 'turgência jugular',
    ],
  },
  {
    label: 'Endocrinologia',
    match: ['endocrin', 'diabet', 'tireoid', 'metabolo'],
    terms: [
      'tirzepatida', 'liraglutida', 'dulaglutida', 'insulina asparte', 'insulina lispro', 'insulina degludeca',
      'pioglitazona', 'linagliptina', 'vildagliptina', 'glimepirida', 'metimazol', 'propiltiouracil',
      'tireoidite de Hashimoto', 'doença de Graves', 'nódulo tireoidiano', 'punção aspirativa por agulha fina',
      'anti-TPO', 'peptídeo C', 'insulina basal', 'cetoacidose', 'hipoglicemia', 'síndrome dos ovários policísticos',
      'paratormônio', 'vitamina D', 'cortisol', 'prolactina', 'testosterona', 'estradiol',
    ],
  },
  {
    label: 'Pediatria',
    match: ['pediatr', 'neonat', 'hebiatr'],
    terms: [
      'puericultura', 'curva de crescimento', 'perímetro cefálico', 'aleitamento materno exclusivo',
      'fórmula infantil', 'introdução alimentar', 'marcos do desenvolvimento', 'bronquiolite', 'otite média aguda',
      'amigdalite', 'gastroenterite', 'soro de reidratação oral', 'icterícia neonatal', 'dermatite atópica',
      'cólica do lactente', 'febre sem sinais localizatórios', 'amoxicilina suspensão', 'ibuprofeno gotas',
      'dipirona gotas', 'paracetamol gotas', 'sulfato ferroso gotas', 'vitamina A e D', 'caderneta de vacinação',
      'tríplice viral', 'pentavalente', 'pneumocócica', 'meningocócica', 'rotavírus',
    ],
  },
  {
    label: 'Ginecologia e obstetrícia',
    match: ['ginec', 'obstet', 'mastolog'],
    terms: [
      'data da última menstruação', 'idade gestacional', 'pré-natal', 'ultrassom morfológico', 'translucência nucal',
      'altura uterina', 'batimentos cardíacos fetais', 'sulfato ferroso', 'ácido fólico', 'anticoncepcional oral',
      'DIU de cobre', 'DIU hormonal', 'implante subdérmico', 'etonogestrel', 'levonorgestrel', 'drospirenona',
      'desogestrel', 'progesterona', 'estradiol', 'mioma uterino', 'endometriose', 'síndrome dos ovários policísticos',
      'colpocitologia oncótica', 'ultrassom transvaginal', 'mamografia', 'BI-RADS', 'climatério', 'menopausa',
      'candidíase vaginal', 'vaginose bacteriana',
    ],
  },
  {
    label: 'Ortopedia',
    match: ['ortop', 'traumat'],
    terms: [
      'fratura', 'entorse', 'luxação', 'tendinite', 'tendinopatia', 'bursite', 'epicondilite', 'fascite plantar',
      'lesão do menisco', 'ligamento cruzado anterior', 'manguito rotador', 'hérnia de disco', 'lombociatalgia',
      'cervicobraquialgia', 'artrose', 'condromalácia', 'síndrome do túnel do carpo', 'dedo em gatilho',
      'escoliose', 'imobilização', 'tala gessada', 'fisioterapia', 'infiltração', 'artroscopia', 'ressonância magnética',
      'raio-X', 'ciclobenzaprina', 'meloxicam', 'etoricoxibe', 'colágeno tipo 2',
    ],
  },
  {
    label: 'Dermatologia',
    match: ['dermat'],
    terms: [
      'dermatite atópica', 'dermatite seborreica', 'dermatite de contato', 'psoríase', 'acne vulgar', 'rosácea',
      'melasma', 'vitiligo', 'urticária', 'micose', 'tinea', 'onicomicose', 'pitiríase versicolor', 'ceratose actínica',
      'carcinoma basocelular', 'melanoma', 'nevo', 'dermatoscopia', 'biópsia de pele', 'isotretinoína',
      'tretinoína', 'adapaleno', 'peróxido de benzoíla', 'clindamicina', 'hidrocortisona', 'mometasona',
      'clobetasol', 'cetoconazol', 'terbinafina', 'protetor solar',
    ],
  },
  {
    label: 'Psiquiatria',
    match: ['psiq'],
    terms: [
      'transtorno depressivo maior', 'transtorno de ansiedade generalizada', 'transtorno bipolar', 'esquizofrenia',
      'TDAH', 'transtorno obsessivo-compulsivo', 'síndrome do pânico', 'insônia', 'ideação suicida', 'anedonia',
      'lítio', 'litemia', 'lamotrigina', 'olanzapina', 'aripiprazol', 'haloperidol', 'clorpromazina',
      'metilfenidato', 'lisdexanfetamina', 'vortioxetina', 'mirtazapina', 'clomipramina', 'lorazepam',
      'bromazepam', 'melatonina', 'psicoterapia',
    ],
  },
  {
    label: 'Neurologia',
    match: ['neuro'],
    terms: [
      'enxaqueca', 'cefaleia tensional', 'aura', 'acidente vascular cerebral', 'AVC isquêmico', 'ataque isquêmico transitório',
      'epilepsia', 'crise convulsiva', 'doença de Parkinson', 'doença de Alzheimer', 'demência', 'neuropatia periférica',
      'esclerose múltipla', 'vertigem', 'nistagmo', 'eletroencefalograma', 'eletroneuromiografia',
      'ressonância magnética de crânio', 'levetiracetam', 'fenitoína', 'lamotrigina', 'oxcarbazepina',
      'levodopa', 'pramipexol', 'donepezila', 'memantina', 'rizatriptana', 'naratriptana', 'flunarizina',
      'toxina botulínica',
    ],
  },
  {
    label: 'Gastroenterologia',
    match: ['gastro', 'hepato', 'proctolog', 'coloproct'],
    terms: [
      'gastrite', 'esofagite', 'Helicobacter pylori', 'úlcera péptica', 'síndrome do intestino irritável',
      'doença de Crohn', 'retocolite ulcerativa', 'doença celíaca', 'esteatose hepática', 'cirrose', 'hepatite B',
      'hepatite C', 'colelitíase', 'pancreatite', 'diverticulite', 'hemorroida', 'fissura anal', 'constipação',
      'diarreia crônica', 'endoscopia', 'colonoscopia', 'elastografia hepática', 'calprotectina fecal',
      'mesalazina', 'azatioprina', 'ursodiol', 'polietilenoglicol', 'sucralfato', 'claritromicina', 'vonoprazana',
    ],
  },
  {
    label: 'Pneumologia',
    match: ['pneumo'],
    terms: [
      'asma', 'DPOC', 'bronquiectasia', 'pneumonia', 'derrame pleural', 'nódulo pulmonar', 'fibrose pulmonar',
      'apneia obstrutiva do sono', 'polissonografia', 'CPAP', 'tuberculose', 'espirometria', 'prova de função pulmonar',
      'tomografia de tórax', 'saturação de oxigênio', 'oxigenoterapia domiciliar', 'tiotrópio', 'umeclidínio',
      'vilanterol', 'fluticasona', 'beclometasona', 'salmeterol', 'brometo de ipratrópio', 'prednisona', 'montelucaste',
      'tabagismo', 'vareniclina',
    ],
  },
  {
    label: 'Urologia',
    match: ['urolog'],
    terms: [
      'hiperplasia prostática benigna', 'PSA', 'toque retal', 'litíase renal', 'cólica renal', 'cálculo urinário',
      'incontinência urinária', 'bexiga hiperativa', 'disfunção erétil', 'varicocele', 'fimose', 'vasectomia',
      'cistoscopia', 'ultrassom de vias urinárias', 'urofluxometria', 'tansulosina', 'doxazosina', 'finasterida',
      'dutasterida', 'tadalafila', 'sildenafila', 'oxibutinina', 'mirabegrona', 'citrato de potássio',
    ],
  },
  {
    label: 'Nefrologia',
    match: ['nefro'],
    terms: [
      'doença renal crônica', 'taxa de filtração glomerular', 'proteinúria', 'albuminúria', 'microalbuminúria',
      'síndrome nefrótica', 'glomerulonefrite', 'hemodiálise', 'diálise peritoneal', 'fístula arteriovenosa',
      'hipercalemia', 'hiponatremia', 'acidose metabólica', 'anemia da doença renal', 'eritropoetina',
      'sevelamer', 'calcitriol', 'bicarbonato de sódio', 'cistatina C', 'relação albumina creatinina',
    ],
  },
  {
    label: 'Reumatologia',
    match: ['reumat'],
    terms: [
      'artrite reumatoide', 'lúpus eritematoso sistêmico', 'espondilite anquilosante', 'gota', 'ácido úrico',
      'fibromialgia', 'osteoporose', 'polimialgia reumática', 'síndrome de Sjögren', 'vasculite', 'FAN', 'fator reumatoide',
      'anti-CCP', 'metotrexato', 'leflunomida', 'hidroxicloroquina', 'sulfassalazina', 'alopurinol', 'colchicina',
      'febuxostate', 'adalimumabe', 'etanercepte', 'tofacitinibe', 'alendronato', 'denosumabe',
    ],
  },
  {
    label: 'Oftalmologia',
    match: ['oftalm'],
    terms: [
      'acuidade visual', 'pressão intraocular', 'tonometria', 'fundo de olho', 'mapeamento de retina',
      'biomicroscopia', 'catarata', 'glaucoma', 'miopia', 'hipermetropia', 'astigmatismo', 'presbiopia',
      'conjuntivite', 'blefarite', 'olho seco', 'retinopatia diabética', 'degeneração macular', 'pterígio',
      'colírio lubrificante', 'timolol', 'latanoprosta', 'brimonidina', 'dorzolamida', 'tobramicina',
      'dexametasona colírio', 'OCT',
    ],
  },
  {
    label: 'Otorrinolaringologia',
    match: ['otorrino'],
    terms: [
      'otite média', 'otite externa', 'rinite alérgica', 'sinusite', 'rinossinusite', 'desvio de septo',
      'hipertrofia de cornetos', 'adenoide', 'amigdalite de repetição', 'zumbido', 'perda auditiva', 'audiometria',
      'impedanciometria', 'nasofibrolaringoscopia', 'labirintite', 'vertigem posicional paroxística benigna',
      'cerume', 'lavagem nasal', 'mometasona spray nasal', 'budesonida spray nasal', 'betaistina', 'cinarizina',
    ],
  },
  {
    label: 'Geriatria',
    match: ['geriatr'],
    terms: [
      'polifarmácia', 'sarcopenia', 'fragilidade', 'risco de queda', 'comprometimento cognitivo', 'mini-mental',
      'demência', 'delirium', 'incontinência urinária', 'osteoporose', 'hipotensão ortostática', 'donepezila',
      'memantina', 'rivastigmina', 'quetiapina', 'vitamina D', 'cálcio',
    ],
  },
  {
    label: 'Infectologia',
    match: ['infecto'],
    terms: [
      'HIV', 'carga viral', 'CD4', 'terapia antirretroviral', 'PrEP', 'PEP', 'tenofovir', 'lamivudina', 'dolutegravir',
      'sífilis', 'VDRL', 'penicilina benzatina', 'hepatite B', 'hepatite C', 'tuberculose', 'dengue', 'chikungunya',
      'toxoplasmose', 'herpes zóster', 'sorologia',
    ],
  },
]

function normalize(value: string): string {
  return value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
}

function collapse(value: string): string {
  let out = ''
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0
    // A OpenAI recusa o pedido inteiro se um termo tiver <, > ou quebra de linha.
    out += code < 0x20 || (code >= 0x7f && code <= 0x9f) || ch === '<' || ch === '>' ? ' ' : ch
  }
  return out.replace(/\s+/g, ' ').trim()
}

/** Termo no formato que a OpenAI aceita, ou null se vazio ou comprido demais. */
export function cleanKeyword(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const out = collapse(value)
  return out && out.length <= MAX_KEYWORD_LENGTH ? out : null
}

/** Especialidades reconhecidas no campo livre do perfil, com a lista de cada uma. */
export function matchSpecialties(specialty: string | null | undefined): Array<{ label: string; terms: string[] }> {
  if (!specialty) return []
  const words = normalize(specialty).split(/[^a-z0-9]+/).filter(Boolean)
  return SPECIALTIES.filter((s) => s.match.some((prefix) => words.some((w) => w.startsWith(prefix)))).map(
    ({ label, terms }) => ({ label, terms })
  )
}

// Verbos que abrem linha de prescrição ("Manter losartana 50 mg").
const LEADING_WORDS = new Set([
  'manter', 'suspender', 'iniciar', 'tomar', 'usar', 'associar', 'trocar', 'prescrevo', 'retirar', 'aumentar',
  'reduzir', 'continuar', 'introduzir', 'solicito', 'solicitar',
])

// "Losartana 50 mg 1x ao dia" → "Losartana". Corta na dose (número depois de
// espaço, para manter "T4 livre" e "vitamina B12"), em parênteses, vírgula,
// dois-pontos e travessão.
function termsFromEntry(entry: unknown): string[] {
  if (typeof entry !== 'string') return []
  const out: string[] = []
  for (const part of entry.split(/[;\n]/)) {
    const head = part.split(/\s\d|[(,:]|\s[-–]\s/)[0]
    const words = collapse(head).split(' ')
    while (words.length > 1 && LEADING_WORDS.has(normalize(words[0]))) words.shift()
    if (words.length > 2 && normalize(words.slice(0, 2).join(' ')) === 'uso de') words.splice(0, 2)
    const term = cleanKeyword(words.join(' ').replace(/[.\-–]+$/, ''))
    if (term && term.length >= 3) out.push(term)
  }
  return out
}

function asList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/** Remédios, diagnósticos e exames de prontuários assinados (medical_record_final). */
export function keywordsFromRecords(records: unknown[]): string[] {
  const out: string[] = []
  for (const record of asList(records)) {
    const soap = (record as { soap?: Record<string, Record<string, unknown> | undefined> } | null)?.soap
    if (!soap || typeof soap !== 'object') continue
    const entries = [
      ...asList(soap.S?.medicamentos_em_uso),
      ...asList(soap.P?.prescricao),
      soap.A?.hipotese_diagnostica,
      ...asList(soap.A?.diagnosticos_secundarios),
      ...asList(soap.O?.exames_solicitados),
    ]
    for (const entry of entries) out.push(...termsFromEntry(entry))
  }
  return out
}

function dedupe(terms: string[]): string[] {
  const seen = new Set<string>()
  return terms.filter((t) => {
    const key = normalize(t)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** Valida os termos que o médico salva em Configurações (PATCH /api/profile). */
export function parseDoctorKeywords(input: unknown): { ok: true; value: string[] } | { ok: false; error: string } {
  if (input === null || input === undefined) return { ok: true, value: [] }
  if (!Array.isArray(input)) return { ok: false, error: 'Envie os termos como lista.' }
  const terms: string[] = []
  for (const item of input) {
    if (typeof item !== 'string') continue
    const term = collapse(item)
    if (!term) continue
    if (term.length > MAX_KEYWORD_LENGTH) {
      return { ok: false, error: `Cada termo pode ter até ${MAX_KEYWORD_LENGTH} caracteres: "${term.slice(0, 30)}…"` }
    }
    terms.push(term)
  }
  const value = dedupe(terms)
  if (value.length > MAX_DOCTOR_KEYWORDS) return { ok: false, error: `Cadastre até ${MAX_DOCTOR_KEYWORDS} termos.` }
  return { ok: true, value }
}

export function buildTranscriptionKeywords({
  patientRecords = [],
  doctorTerms = [],
  specialty = null,
}: {
  patientRecords?: unknown[]
  doctorTerms?: string[] | null
  specialty?: string | null
}): string[] {
  const ordered = [
    ...keywordsFromRecords(patientRecords),
    ...asList(doctorTerms).map(cleanKeyword),
    ...matchSpecialties(specialty).flatMap((s) => s.terms),
    ...BASE_KEYWORDS,
  ].filter((t): t is string => !!t)
  return dedupe(ordered).slice(0, MAX_KEYWORDS)
}

/**
 * Monta o vocabulário de uma gravação: perfil de quem gravou (especialidade e
 * termos próprios) e prontuários assinados do mesmo paciente na mesma account.
 * Client admin (rota de cron): o filtro por account_id é o que separa as contas.
 */
export async function loadTranscriptionKeywords(
  supabase: SupabaseClient<Database>,
  transcription: { id: string; account_id: string; patient_id: string | null; recorded_by: string }
): Promise<string[]> {
  const [profileResult, historyResult] = await Promise.all([
    supabase.from('profiles').select('specialty, transcription_keywords').eq('id', transcription.recorded_by).maybeSingle(),
    transcription.patient_id
      ? supabase
          .from('transcriptions')
          .select('medical_record_final')
          .eq('account_id', transcription.account_id)
          .eq('patient_id', transcription.patient_id)
          .eq('status', 'signed')
          .neq('id', transcription.id)
          .order('signed_at', { ascending: false })
          .limit(PATIENT_RECORDS_LIMIT)
      : Promise.resolve({ data: [] as Array<{ medical_record_final: unknown }> }),
  ])
  const profile = profileResult.data as { specialty: string | null; transcription_keywords: string[] | null } | null
  const history = asList(historyResult.data) as Array<{ medical_record_final?: unknown } | null>
  return buildTranscriptionKeywords({
    patientRecords: history.map((row) => row?.medical_record_final),
    doctorTerms: profile?.transcription_keywords ?? [],
    specialty: profile?.specialty ?? null,
  })
}
