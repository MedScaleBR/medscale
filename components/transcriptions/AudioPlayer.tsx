// Gravações longas chegam em várias partes (ver lib/transcriptions/audio-parts):
// um player por parte, na ordem da consulta.
export function AudioPlayer({ audioUrls }: { audioUrls: string[] }) {
  return (
    <div className="rounded-xl border border-[var(--navy-06)] bg-white p-4 shadow-[var(--shadow-sm)]">
      <p className="mb-2 text-xs font-medium text-gray-400">Áudio da consulta</p>
      {audioUrls.length ? (
        <div className="space-y-2">
          {audioUrls.map((url, i) => (
            <div key={url}>
              {audioUrls.length > 1 && (
                <p className="mb-1 text-xs text-gray-400">
                  Parte {i + 1} de {audioUrls.length}
                </p>
              )}
              <audio controls preload="none" src={url} className="w-full">
                Seu navegador não suporta reprodução de áudio.
              </audio>
            </div>
          ))}
        </div>
      ) : (
        <p className="text-sm text-gray-400">Áudio removido após o período de retenção.</p>
      )}
    </div>
  )
}
