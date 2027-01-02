import './LandingPage.css'

const features = [
  ['Rooms at a glance', 'Har room ka status ek screen par — available, occupied, cleaning ya maintenance. Register dhundhne ki tension khatam.'],
  ['Reservations, no double booking', 'Booking add karo, dates check hote hain khud. Ek room do guest ko galti se nahi jayega.'],
  ['Check-in & check-out', 'Guest aaya, check-in. Guest gaya, check-out. Room status apne aap update.'],
  ['Cleaning status', 'Check-out ke baad room cleaning mein jata hai. Saaf ho jaye to ek tap mein available.'],
  ['Phone par chalta hai', 'Koi computer zaroori nahi. Front desk par phone se hi poora hotel sambhalo.'],
  ['Simple Hindi-English', 'Bade software wali uljhan nahi. Seedhe shabd, seedha kaam — staff ko sikhana asaan.'],
]

const steps = [
  ['1', 'Account banao', 'Email aur password se free trial shuru karo. Card nahi chahiye.'],
  ['2', 'Apne rooms add karo', 'Room number, type aur rate daalo. Kuch minute mein setup ready.'],
  ['3', 'Booking lena shuru karo', 'Reservation, check-in, check-out — sab ek jagah, phone se.'],
]

const faqs = [
  ['Free trial kaise shuru karun?', 'Upar "Start free trial" dabao, email-password se account banao, apne hotel ki details daalo — bas, aap ready hain.'],
  ['Kya ye phone par chalega?', 'Haan. Roomchart phone, tablet aur computer — teeno par browser mein chalta hai. Koi app install nahi karna.'],
  ['Mera data safe hai?', 'Aapka account password Firebase Authentication se protected hai, aur aapke hotel ka data sirf aapke account se khulta hai.'],
  ['Setup mein madad milegi?', 'Setup khud kuch minute ka hai — profile, hotel details, phir rooms. Kahin atkein to hum madad karenge.'],
  ['Ye kis ke liye hai?', 'Chhote hotels, guest houses aur lodges ke liye jo abhi register, Excel ya WhatsApp par kaam chala rahe hain.'],
]

const rooms = [
  ['101', 'Deluxe', 'Available', 'available'],
  ['102', 'Standard', 'Occupied', 'occupied'],
  ['103', 'Deluxe', 'Cleaning', 'cleaning'],
  ['104', 'Family', 'Available', 'available'],
  ['105', 'Standard', 'Occupied', 'occupied'],
  ['106', 'Deluxe', 'Available', 'available'],
]

export default function LandingPage({ onStart, onLogin, onLegal }) {
  return (
    <main className="landing">
      <header className="landing-nav">
        <span className="landing-brand">roomchart<span>.</span></span>
        <nav aria-label="Landing">
          <a href="#demo">Demo</a>
          <a href="#features">Features</a>
          <a href="#how">Kaise kaam karta hai</a>
          <a href="#faq">Sawaal</a>
        </nav>
        <div className="landing-nav-actions">
          <button type="button" className="landing-login" onClick={onLogin}>Log in</button>
          <button type="button" className="landing-cta small" onClick={onStart}>Start free trial</button>
        </div>
      </header>

      <section className="landing-hero">
        <div className="landing-hero-copy">
          <p className="landing-eyebrow">SMALL HOTELS · GUEST HOUSES · LODGES</p>
          <h1>Every room,<br />at a glance.</h1>
          <p className="landing-sub">
            Roomchart chhote hotels ke liye simple digital register hai —
            rooms, reservations, check-in aur check-out, sab ek screen par.
            Paper register aur Excel ki uljhan khatam.
          </p>
          <div className="landing-hero-actions">
            <button type="button" className="landing-cta" onClick={onStart}>Start free trial →</button>
            <button type="button" className="landing-secondary" onClick={onLogin}>Log in</button>
          </div>
          <p className="landing-note">Free trial · Card nahi chahiye · Phone par chalta hai</p>
        </div>
        <div className="landing-preview" aria-hidden="true">
          <div className="landing-preview-head">
            <span>Aaj ke rooms</span><span className="landing-preview-badge">Live</span>
          </div>
          <div className="landing-rooms">
            {rooms.map(([num, type, status, cls]) => (
              <div className={`landing-room ${cls}`} key={num}>
                <strong>{num}</strong><span>{type}</span><em>{status}</em>
              </div>
            ))}
          </div>
          <p className="landing-preview-foot">3 available · 2 occupied · 1 cleaning</p>
        </div>
      </section>

      <section id="demo" className="landing-section landing-demo">
        <div className="landing-demo-copy">
          <h2>Ek minute mein demo dekho</h2>
          <p className="landing-section-sub">
            Account banana, hotel setup, rooms add karna aur booking lena —
            poora flow is chhoti si video mein. Koi lamba training nahi,
            seedha kaam ki baat.
          </p>
          <button type="button" className="landing-cta" onClick={onStart}>Start free trial →</button>
          <p className="landing-note">Free trial · Card nahi chahiye</p>
        </div>
        <div className="landing-demo-phone">
          <video
            controls
            playsInline
            preload="none"
            poster="/roomchart-demo-poster.jpg"
            aria-label="Roomchart demo video — account, setup, rooms aur booking"
          >
            <source src="/roomchart-demo.mp4" type="video/mp4" />
            Aapka browser video nahi chala pa raha.
          </video>
        </div>
      </section>

      <section id="features" className="landing-section">
        <h2>Hotel chalana, bina uljhan ke</h2>
        <p className="landing-section-sub">Jo kaam roz front desk par hota hai, wahi Roomchart asaan karta hai.</p>
        <div className="landing-grid">
          {features.map(([title, text]) => (
            <article className="landing-card" key={title}><h3>{title}</h3><p>{text}</p></article>
          ))}
        </div>
      </section>

      <section id="how" className="landing-section alt">
        <h2>Teen step mein shuru</h2>
        <div className="landing-grid three">
          {steps.map(([num, title, text]) => (
            <article className="landing-card step" key={num}>
              <span className="landing-step-num">{num}</span><h3>{title}</h3><p>{text}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="landing-section">
        <h2>Kis ke liye hai Roomchart?</h2>
        <p className="landing-who">
          10–40 rooms wale independent hotels, guest houses aur lodges —
          khaas taur par unke liye jo abhi register, Excel ya WhatsApp par
          bookings sambhal rahe hain. Bade chain software ki keemat aur
          uljhan ke bina, roz ka kaam saaf aur tez.
        </p>
      </section>

      <section id="faq" className="landing-section alt">
        <h2>Aksar poochhe jaane wale sawaal</h2>
        <div className="landing-faq">
          {faqs.map(([q, a]) => (
            <details key={q}><summary>{q}</summary><p>{a}</p></details>
          ))}
        </div>
      </section>

      <section className="landing-final">
        <h2>Apna hotel aaj hi digital karo.</h2>
        <p>Free trial shuru karo — kuch minute mein pehla room add ho jayega.</p>
        <button type="button" className="landing-cta" onClick={onStart}>Start free trial →</button>
      </section>

      <footer className="landing-footer">
        <span>© 2026 Roomchart · Every room, at a glance.</span>
        <span>
          <button type="button" onClick={() => onLegal('terms')}>Terms</button>
          <button type="button" onClick={() => onLegal('privacy')}>Privacy Policy</button>
          <button type="button" onClick={onLogin}>Log in</button>
        </span>
      </footer>
    </main>
  )
}
