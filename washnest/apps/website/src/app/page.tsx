import { Header } from '@/components/Header';
import { Hero } from '@/components/Hero';
import { Services } from '@/components/Services';
import { HowItWorks } from '@/components/HowItWorks';
import { AreaCoverage } from '@/components/AreaCoverage';
import { WhyChooseUs } from '@/components/WhyChooseUs';
import { CTABanner } from '@/components/CTABanner';
import { Footer } from '@/components/Footer';
import { FAQ } from '@/components/FAQ';
import { siteConfig } from '@/lib/config';

const faqJsonLd = {
  '@context': 'https://schema.org',
  '@type': 'FAQPage',
  mainEntity: [
    {
      '@type': 'Question',
      name: `What is the cost of laundry service in ${siteConfig.addressLocality}?`,
      acceptedAnswer: {
        '@type': 'Answer',
        text: `${siteConfig.name} offers washing at ₹80/kg with a minimum order of 5 kg, ironing, and dry cleaning for clothing and household items. Drop off your clothes at our Banashankari shop.`,
      },
    },
    {
      '@type': 'Question',
      name: `Do you offer pickup and delivery laundry service near ${siteConfig.addressLocality}?`,
      acceptedAnswer: {
        '@type': 'Answer',
        text: `Drop-off at our Banashankari shop is our primary service. Contact us on WhatsApp to check whether pickup and delivery can be arranged for your location and confirm any applicable charges.`,
      },
    },
    {
      '@type': 'Question',
      name: 'How do I submit clothes for laundry?',
      acceptedAnswer: {
        '@type': 'Answer',
        text: `Visit our shop at ${siteConfig.address} or message us on WhatsApp at ${siteConfig.phone} to confirm the service and expected turnaround.`,
      },
    },
    {
      '@type': 'Question',
      name: `What areas do you serve in ${siteConfig.addressRegion}?`,
      acceptedAnswer: {
        '@type': 'Answer',
        text: `We currently serve ${siteConfig.areas.join(', ')} and nearby areas in ${siteConfig.addressLocality}, ${siteConfig.addressRegion}. Contact us to check whether pickup and delivery can be arranged for your location.`,
      },
    },
    {
      '@type': 'Question',
      name: 'What laundry services do you offer?',
      acceptedAnswer: {
        '@type': 'Answer',
        text: `${siteConfig.name} offers washing at ₹80/kg (minimum 5 kg), ironing, dry cleaning for women's wear, household items and men's wear, and drop-off service at our Banashankari shop. See our complete price list for every item.`,
      },
    },
    {
      '@type': 'Question',
      name: 'How long does the laundry service take?',
      acceptedAnswer: {
        '@type': 'Answer',
        text: 'Turnaround depends on the service and item. Ask our team for an expected ready time when you submit your clothes.',
      },
    },
    {
      '@type': 'Question',
      name: `What are your laundry shop timings in ${siteConfig.addressLocality}?`,
      acceptedAnswer: {
        '@type': 'Answer',
        text: `${siteConfig.name} is open ${siteConfig.hoursLabel}. You can visit our shop at ${siteConfig.address} or message us on WhatsApp for service information.`,
      },
    },
  ],
};

const breadcrumbJsonLd = {
  '@context': 'https://schema.org',
  '@type': 'BreadcrumbList',
  itemListElement: [
    {
      '@type': 'ListItem',
      position: 1,
      name: 'Home',
      item: siteConfig.url,
    },
  ],
};

export default function HomePage() {
  return (
    <>
      <Header />
      <main>
        <Hero />
        <Services />
        <HowItWorks />
        <AreaCoverage />
        <WhyChooseUs />
        <FAQ />
        <CTABanner />
      </main>
      <Footer />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(faqJsonLd) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbJsonLd) }}
      />
    </>
  );
}
