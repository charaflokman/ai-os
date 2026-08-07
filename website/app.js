// Amadeus v0.1.1 separate presentation website interactivity
document.addEventListener('DOMContentLoaded', () => {
  console.log('Amadeus v0.1.1 Separated Website initialized.');

  // Smooth scroll behavior
  const navLinks = document.querySelectorAll('header nav a');
  navLinks.forEach(link => {
    link.addEventListener('click', (e) => {
      e.preventDefault();
      const targetId = link.getAttribute('href');
      const targetSection = document.querySelector(targetId);
      if (targetSection) {
        targetSection.scrollIntoView({ behavior: 'smooth' });
      }
    });
  });
});
