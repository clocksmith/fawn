// speak jobs.json : [{voice,text,out,rate}] -> out.s16 (16 kHz mono) and out.json (word and sound times). Never plays anything.
import AVFoundation
struct Job: Codable { let voice: String; let text: String; let out: String; let rate: Float? }
struct Mark: Codable { let kind: String; let at: Double; let text: String }
if CommandLine.arguments[1] == "--voices" { for v in AVSpeechSynthesisVoice.speechVoices() where v.language.hasPrefix("en") { print(v.identifier, "|", v.name, "|", v.language, "|", v.gender.rawValue) }; exit(0) }
let jobs = try! JSONDecoder().decode([Job].self, from: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))
let synth = AVSpeechSynthesizer(); var n = 0
func next() {
  guard n < jobs.count else { exit(0) }
  let j = jobs[n]; n += 1
  let u = AVSpeechUtterance(string: j.text); u.voice = AVSpeechSynthesisVoice(identifier: j.voice); if let r = j.rate { u.rate = r }
  var pcm = [Float](), rate = 22050.0, marks = [(String, Int, String)](), bytes = 2, over = false
  synth.write(u, toBufferCallback: { b in
    guard let b = b as? AVAudioPCMBuffer else { return }
    if b.frameLength == 0 { if over { return }; over = true
      let src = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: rate, channels: 1, interleaved: false)!, dst = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true)!
      let ib = AVAudioPCMBuffer(pcmFormat: src, frameCapacity: AVAudioFrameCount(max(1, pcm.count)))!; ib.frameLength = AVAudioFrameCount(pcm.count); for i in 0..<pcm.count { ib.floatChannelData![0][i] = pcm[i] }
      let ob = AVAudioPCMBuffer(pcmFormat: dst, frameCapacity: AVAudioFrameCount(Double(pcm.count) * 16000 / rate + 4096))!; var given = false; var e: NSError?
      AVAudioConverter(from: src, to: dst)!.convert(to: ob, error: &e) { _, s in if given { s.pointee = .endOfStream; return nil }; given = true; s.pointee = .haveData; return ib }
      try! Data(bytes: ob.int16ChannelData![0], count: Int(ob.frameLength) * 2).write(to: URL(fileURLWithPath: j.out + ".s16"))
      try! JSONEncoder().encode(marks.map { Mark(kind: $0.0, at: Double($0.1) / Double(bytes) / rate, text: $0.2) }).write(to: URL(fileURLWithPath: j.out + ".json"))
      DispatchQueue.main.async { next() }; return }
    rate = b.format.sampleRate; bytes = Int(b.format.streamDescription.pointee.mBytesPerFrame)
    let k = Int(b.frameLength); if let f = b.floatChannelData { for i in 0..<k { pcm.append(f[0][i]) } } else if let s = b.int16ChannelData { for i in 0..<k { pcm.append(Float(s[0][i]) / 32768) } }
  }, toMarkerCallback: { ms in for m in ms { let k = m.mark == .word ? "word" : m.mark == .phoneme ? "phone" : "other"; let t = k == "phone" ? m.phoneme : (j.text as NSString).substring(with: NSIntersectionRange(m.textRange, NSRange(location: 0, length: (j.text as NSString).length))); marks.append((k, Int(m.byteSampleOffset), t)) } })
}
next(); RunLoop.main.run(until: Date(timeIntervalSinceNow: 900))
